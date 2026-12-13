// Cliente minimo da X API v2: zero dependencias, so `fetch` nativo.
// Estrategia de resiliencia:
//  - 429 (rate limit): NAO insiste. Lanca XApiError com o horario de reset
//    para a proxima tentativa ser so no proximo ciclo agendado.
//  - 5xx / erro de rede: retry com backoff exponencial curto (3 tentativas).
//  - Timeout de 20s por requisicao (AbortController).

export class XApiError extends Error {
  constructor(message, { status = null, resetAt = null, code = null } = {}) {
    super(message);
    this.name = 'XApiError';
    this.status = status;
    this.resetAt = resetAt; // Date ou null
    this.code = code;
  }
}

const REQUEST_TIMEOUT_MS = 20_000;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function resetDateFromHeaders(headers) {
  const reset = headers.get('x-rate-limit-reset');
  if (reset) {
    const ts = Number(reset);
    if (Number.isFinite(ts)) return new Date(ts * 1000);
  }
  const retryAfter = headers.get('retry-after');
  if (retryAfter) {
    const secs = Number(retryAfter);
    if (Number.isFinite(secs)) return new Date(Date.now() + secs * 1000);
  }
  return null;
}

async function readBodySafe(res) {
  try {
    const text = await res.text();
    return text ? JSON.parse(text) : {};
  } catch {
    return {};
  }
}

function describeError(status, body) {
  const detail =
    body?.detail || body?.title || body?.errors?.[0]?.message || '';
  const hints = {
    401: 'token invalido ou revogado — gere um novo Bearer Token no Developer Console',
    403: 'sem creditos/cota ou sem permissao — confira seu saldo e limite no Developer Console (console.x.com)',
    404: 'usuario nao encontrado — confira X_USERNAME',
    429: 'rate limit atingido — aguarde o reset (a ferramenta nao vai martelar a API)',
  };
  const hint = hints[status] ? ` (${hints[status]})` : '';
  return `X API HTTP ${status}${detail ? `: ${detail}` : ''}${hint}`;
}

async function fetchJson(url, { token, method = 'GET', headers = {}, body = null } = {}) {
  const maxAttempts = 3;
  let lastError = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const res = await fetch(url, {
        method,
        signal: controller.signal,
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          ...headers,
        },
        body,
      });
      clearTimeout(timer);

      if (res.ok) return await readBodySafe(res);

      const parsed = await readBodySafe(res);
      const err = new XApiError(describeError(res.status, parsed), {
        status: res.status,
        resetAt: resetDateFromHeaders(res.headers),
        code: parsed?.errors?.[0]?.code ?? null,
      });

      if (res.status === 429) throw err; // nao insistir em 429
      if (res.status >= 500 && attempt < maxAttempts) {
        lastError = err;
        await sleep(600 * 2 ** (attempt - 1) + Math.random() * 250);
        continue;
      }
      throw err;
    } catch (err) {
      clearTimeout(timer);
      if (err instanceof XApiError) throw err;
      // Erro de rede/timeout: tenta de novo com backoff
      lastError = new XApiError(`falha de rede ao chamar a X API: ${err.message}`, {
        code: err.name === 'AbortError' ? 'timeout' : 'network',
      });
      if (attempt < maxAttempts) {
        await sleep(600 * 2 ** (attempt - 1) + Math.random() * 250);
        continue;
      }
      throw lastError;
    }
  }
  throw lastError;
}

// Aceita Bearer pronto ou troca API Key+Secret por um Bearer temporario.
export async function getBearerToken(config) {
  if (config.bearerToken) return config.bearerToken;
  if (!config.apiKey || !config.apiSecret) {
    throw new XApiError(
      'faltam credenciais: defina X_BEARER_TOKEN ou X_API_KEY + X_API_SECRET',
    );
  }
  const base = config.apiBase.endsWith('/2')
    ? config.apiBase.slice(0, -2)
    : config.apiBase;
  const basic = Buffer.from(
    `${encodeURIComponent(config.apiKey)}:${encodeURIComponent(config.apiSecret)}`,
  ).toString('base64');

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(`${base}/oauth2/token`, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        Authorization: `Basic ${basic}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: 'grant_type=client_credentials',
    });
    clearTimeout(timer);
    const body = await readBodySafe(res);
    if (!res.ok || !body.access_token) {
      throw new XApiError(
        `nao foi possivel obter Bearer Token com API Key+Secret: ${describeError(res.status, body)}`,
        { status: res.status },
      );
    }
    return body.access_token;
  } finally {
    clearTimeout(timer);
  }
}

export async function getUserByUsername(token, username, config) {
  const params = new URLSearchParams({
    'user.fields': 'name,username,profile_image_url,description,public_metrics',
  });
  const body = await fetchJson(
    `${config.apiBase}/users/by/username/${encodeURIComponent(username)}?${params}`,
    { token },
  );
  if (!body.data?.id) {
    throw new XApiError(`usuario @${username} nao encontrado na X API`, { status: 404 });
  }
  return body.data;
}

// Busca posts do usuario. Com `sinceId`, pede SOMENTE posts novos
// (e isso que mantem o consumo de leituras/creditos perto de zero
// entre um post e outro). Pagina para tras apenas se houver posts
// demais para uma pagina so — e sinaliza truncamento para o chamador
// nao pular posts no meio do caminho.
export async function getUserTweets(token, userId, config, { sinceId = null, maxResults = 20, maxPages = 1 } = {}) {
  const tweets = [];
  const includes = { tweets: [], media: [], users: [] };
  let paginationToken = null;
  let truncated = false;

  for (let page = 0; page < maxPages; page++) {
    const params = new URLSearchParams({
      max_results: String(maxResults),
      'tweet.fields': 'created_at,public_metrics,entities,author_id,lang',
      'expansions':
        'attachments.media_keys,referenced_tweets.id,referenced_tweets.id.author_id',
      'media.fields': 'type,url,preview_image_url,alt_text,width,height',
      'user.fields': 'name,username,profile_image_url',
    });
    const exclude = [];
    if (!config.includeReplies) exclude.push('replies');
    if (!config.includeRetweets) exclude.push('retweets');
    if (exclude.length) params.set('exclude', exclude.join(','));
    if (sinceId) params.set('since_id', sinceId);
    if (paginationToken) params.set('pagination_token', paginationToken);

    const body = await fetchJson(
      `${config.apiBase}/users/${encodeURIComponent(userId)}/tweets?${params}`,
      { token },
    );

    if (Array.isArray(body.data)) tweets.push(...body.data);
    if (Array.isArray(body.includes?.tweets)) includes.tweets.push(...body.includes.tweets);
    if (Array.isArray(body.includes?.media)) includes.media.push(...body.includes.media);
    if (Array.isArray(body.includes?.users)) includes.users.push(...body.includes.users);

    paginationToken = body.meta?.next_token || null;
    if (!paginationToken) break;
    if (page === maxPages - 1) truncated = true; // ainda havia pagina, mas paramos
  }

  return { tweets, includes, truncated };
}

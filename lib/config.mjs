// Configuracao central. Tudo vem de variaveis de ambiente (nunca hardcode
// segredos no codigo) para funcionar igual no GitHub Actions, na Vercel
// e localmente.

function intInRange(value, fallback, min, max) {
  const n = Number.parseInt(value ?? '', 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function csvList(value) {
  return String(value ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

const DEFAULT_SOURCES = ['ssr', 'nitter', 'guest', 'syndication', 'jina'];

export function getConfig(env = process.env) {
  const username = (env.X_USERNAME || '').trim().replace(/^@/, '');
  const apiBase = (env.X_API_BASE_URL || 'https://api.x.com/2').replace(/\/+$/, '');

  return {
    // Conta alvo
    username,
    userId: (env.X_USER_ID || '').trim() || null,

    // Autenticacao: Bearer direto OU API Key + Secret (a ferramenta
    // troca key/secret por um Bearer temporario via OAuth2 client_credentials)
    bearerToken: (env.X_BEARER_TOKEN || '').trim() || null,
    apiKey: (env.X_API_KEY || '').trim() || null,
    apiSecret: (env.X_API_SECRET || '').trim() || null,
    apiBase,

    // Filtros dos posts
    includeReplies: env.INCLUDE_REPLIES === 'true', // padrao: esconde replies (feed mais limpo)
    includeRetweets: env.INCLUDE_RETWEETS !== 'false', // padrao: inclui RTs

    // Volumes
    initialMaxResults: intInRange(env.INITIAL_MAX_RESULTS, 20, 5, 100),
    maxStoredItems: intInRange(env.MAX_STORED_ITEMS, 100, 10, 500),
    maxFeedItems: intInRange(env.MAX_FEED_ITEMS, 50, 1, 200),

    // Na Vercel, o endpoint /rss.xml so chama a API do X se o cache estiver
    // mais velho que isso. E a trava que impede leitores de RSS (que consultam
    // toda hora) de queimarem sua cota/creditos.
    refreshIntervalMinutes: intInRange(env.REFRESH_INTERVAL_MINUTES, 30, 5, 1440),

    // Cadeia de fontes (padrao gratuita, sem token):
    // ssr (pagina publica do perfil) -> nitter (RSS de instancias) ->
    // guest (API web v1.1 sem login) -> syndication -> official (se houver credencial)
    sources: (() => {
      const list = csvList(env.FEED_SOURCES).map((s) => s.toLowerCase());
      return list.length ? list : [...DEFAULT_SOURCES];
    })(),
    // Templates de RSS por perfil; {username} e substituido. Aceita Nitter,
    // RSSHub auto-hospedado etc. Vazio aqui = usa a lista padrao em sources/index.mjs
    rssTemplates: csvList(env.NITTER_INSTANCES),
    guestBearer: (env.X_GUEST_BEARER || '').trim() || null,
    ssrBaseUrl: (env.X_SSR_BASE_URL || '').trim().replace(/\/+$/, '') || null,
    jinaBaseUrl: (env.JINA_BASE_URL || '').trim().replace(/\/+$/, '') || null,

    // Protecao do endpoint /api/refresh (agendadores externos)
    cronSecret: (env.CRON_SECRET || '').trim() || null,

    // Persistencia opcional na Vercel (Upstash Redis via REST, sem SDK)
    kvUrl: (env.UPSTASH_REDIS_REST_URL || '').trim().replace(/\/+$/, '') || null,
    kvToken: (env.UPSTASH_REDIS_REST_TOKEN || '').trim() || null,

    // Aparencia do feed
    siteUrl: (env.SITE_URL || '').trim().replace(/\/+$/, '') || null,
    feedTitle: (env.FEED_TITLE || '').trim() || null,
    feedDescription: (env.FEED_DESCRIPTION || '').trim() || null,
    language: (env.FEED_LANGUAGE || 'pt-BR').trim(),
  };
}

export function missingConfig(config) {
  const missing = [];
  if (!config.username && !config.userId) missing.push('X_USERNAME (ou X_USER_ID)');
  // Credenciais da API oficial sao opcionais: sao apenas uma fonte entre
  // varias na cadeia (e a unica paga). Sem elas, ssr/nitter/guest assumem.
  return missing;
}

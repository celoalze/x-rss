// Orquestracao: a mesma funcao "refreshFeed" e usada pelo script do
// GitHub Actions e pelos endpoints da Vercel. Ela:
//  1. Respeita o intervalo minimo entre tentativas (economia/limite)
//  2. Tenta a cadeia de fontes em ordem ate uma devolver posts
//     (SSR do perfil -> RSS/Nitter -> Guest -> Syndication -> Oficial)
//  3. Em caso de falha total, devolve o cache antigo intacto (stale)
//     em vez de derrubar o feed — leitores continuam recebendo
//     os posts conhecidos

import { missingConfig } from './config.mjs';
import { compareIdsDesc } from './rss.mjs';
import { buildFetchers } from './sources/index.mjs';

export function emptyState(config) {
  return {
    version: 1,
    username: config.username || null,
    userId: config.userId || null,
    author: null,
    sinceId: null,
    items: [],
    lastFetchAt: null,
    lastSuccessAt: null,
    lastError: null,
    source: null,
    sourceErrors: {},
  };
}

export function normalizeState(loaded, config) {
  return { ...emptyState(config), ...(loaded || {}) };
}

// Chave secundaria de deduplicacao: o mesmo post buscado por fontes
// diferentes pode vir com IDs diferentes (real x sintetico por hash).
// Normaliza removendo URLs t.co (uma fonte traz o texto cru com t.co,
// outra traz o texto renderizado sem o link).
export function normalizedText(item) {
  return String(item.text || '')
    .replace(/https?:\/\/t\.co\/\S+/gi, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

export function textKey(item) {
  return `${String(item.authorUsername || '').toLowerCase()}|${normalizedText(item)}`;
}

function itemRichness(item) {
  let score = 0;
  if (item.metrics) score += 2;
  if (item.urls?.length) score += 1;
  if (item.syntheticId) score -= 4;
  return score;
}

export function mergeItems(existing, incoming, maxStored) {
  const byId = new Map();
  const byText = new Map();
  const put = (item) => {
    byId.set(item.id, item);
    if (normalizedText(item)) byText.set(textKey(item), item);
  };
  const remove = (item) => {
    byId.delete(item.id);
    if (byText.get(textKey(item)) === item) byText.delete(textKey(item));
  };

  for (const item of existing || []) put(item);

  for (const item of incoming || []) {
    const sameId = byId.get(item.id);
    if (sameId) {
      // versao nova sobrescreve (post editado) — mas se a fonte nao trouxer
      // data (ex.: Jina), preserva a de primeira vista ja gravada
      put(sameId && !item.createdAt && sameId.createdAt ? { ...item, createdAt: sameId.createdAt } : item);
      continue;
    }
    const sameText = byText.get(textKey(item));
    if (sameText) {
      // Mesmo post com outro ID: fica a versao mais rica (ID real/metricas
      // vencem hash sintetico). Troca preserva a data se a nova nao tiver.
      if (itemRichness(item) > itemRichness(sameText)) {
        const winner = !item.createdAt && sameText.createdAt ? { ...item, createdAt: sameText.createdAt } : item;
        remove(sameText);
        put(winner);
      }
      continue;
    }
    put(item);
  }

  // Faxina final: caches ja poluídos com o mesmo post em duas fontes
  // (IDs diferentes) colapsam para a versao mais rica detectada acima.
  const bestByText = new Map();
  for (const item of byId.values()) {
    if (!normalizedText(item)) continue;
    const key = textKey(item);
    const prev = bestByText.get(key);
    if (!prev || itemRichness(item) > itemRichness(prev)) bestByText.set(key, item);
  }
  for (const item of [...byId.values()]) {
    if (normalizedText(item) && bestByText.get(textKey(item)) !== item) byId.delete(item.id);
  }

  return [...byId.values()]
    .sort((a, b) => compareIdsDesc(a.id, b.id))
    .slice(0, maxStored);
}

function isRetweet(item) {
  return Boolean(item.retweetOf) || /^RT @[\p{L}\p{N}_]+:/u.test(item.text || '');
}

function applyFilters(items, config) {
  return items.filter((item) => {
    if (item.id == null || item.id === '') return false;
    if (!config.includeRetweets && isRetweet(item)) return false;
    if (!config.includeReplies && item.inReplyToId && !item.retweetOf) return false;
    return true;
  });
}

function stateSnapshot(state) {
  return JSON.stringify({
    items: state.items,
    sinceId: state.sinceId,
    userId: state.userId,
    author: state.author,
  });
}

export async function refreshFeed({
  config,
  store,
  force = false,
  touchLastFetch = true,
  nowMs = Date.now(),
  fetchers = null,
}) {
  const missing = missingConfig(config);
  let state = normalizeState(await store.load(), config);

  // Troca de conta sem userId confiavel: zera a copia para nao vazar
  // posts da conta antiga no feed novo
  if (state.username && config.username && state.username !== config.username && state.userId && !config.userId) {
    state = emptyState(config);
  }
  if (config.username) state.username = config.username;
  if (config.userId && state.userId !== config.userId) {
    state.userId = config.userId;
    if (state.sinceId && !state.items.length) state.sinceId = null;
  }

  const beforeSnapshot = stateSnapshot(state);
  const intervalMs = config.refreshIntervalMinutes * 60_000;
  const cacheIsFresh =
    state.lastFetchAt && nowMs - new Date(state.lastFetchAt).getTime() < intervalMs;

  if (!force && cacheIsFresh && state.items.length > 0) {
    return { state, refreshed: false, reason: 'fresh', newCount: 0, error: null, source: state.source };
  }
  if (missing.length > 0) {
    const error = new Error(`configuracao faltando: ${missing.join(', ')}`);
    return { state, refreshed: false, reason: 'error', newCount: 0, error };
  }

  const chain = fetchers || buildFetchers(config);
  const failures = {};
  let lastError = null;

  for (const fetcher of chain) {
    try {
      const result = await fetcher.fetch({
        username: config.username || state.author?.username || state.username,
        sinceId: state.sinceId,
        userId: state.userId,
        author: state.author,
      });
      const structured = Boolean(result) && !Array.isArray(result);
      const rawItems = Array.isArray(result) ? result : result?.items || [];
      const items = applyFilters(rawItems, config);
      // Lista vazia de fonte simples = bloqueio/layout mudado -> proxima fonte.
      // Lista vazia de fonte estruturada (oficial com since_id) = sucesso
      // sem posts novos.
      if (items.length === 0 && !structured) {
        failures[fetcher.name] = 'respondeu sem posts utilizaveis';
        continue;
      }

      if (structured) {
        if (result.userId) state.userId = result.userId;
        if (result.author) state.author = result.author;
      }
      if (!state.author && items[0]?.authorUsername) {
        state.author = {
          name: items[0].authorName || items[0].authorUsername,
          username: items[0].authorUsername,
          description: null,
          avatarUrl: null,
        };
      }

      let newIds = 0;
      if (items.length) {
        const previousIds = new Set(state.items.map((i) => i.id));
        state.items = mergeItems(state.items, items, config.maxStoredItems);
        newIds = state.items.filter((i) => !previousIds.has(i.id)).length;

        if (structured && result.sinceId) {
          state.sinceId = result.sinceId;
        } else {
          const maxId = items.reduce((m, i) => (BigInt(i.id) > BigInt(m) ? i.id : m), items[0].id);
          if (!state.sinceId || BigInt(maxId) > BigInt(state.sinceId)) state.sinceId = maxId;
        }
      }

      // Itens sem data (fontes que nao expoem data): carimba a primeira vista
      if (!structured) {
        const seenAt = new Date(nowMs).toISOString();
        state.items = state.items.map((i) => (i.createdAt ? i : { ...i, createdAt: seenAt }));
      }
      state.source = fetcher.name;
      state.sourceErrors = failures;
      state.lastError = null;
      const changed = stateSnapshot(state) !== beforeSnapshot;
      if (touchLastFetch || changed || !state.lastFetchAt) {
        state.lastFetchAt = new Date(nowMs).toISOString();
        state.lastSuccessAt = new Date(nowMs).toISOString();
      }
      // No modo arquivo (GitHub), so persiste se o conteudo mudou de verdade:
      // evita commit vazio a cada ciclo sem post novo.
      if (touchLastFetch || changed) {
        await store.save(state).catch(() => {});
      }
      return {
        state,
        refreshed: true,
        reason: changed && newIds > 0 ? 'updated' : 'no-new-posts',
        newCount: newIds,
        returnedCount: rawItems.length,
        error: null,
        source: fetcher.name,
        sourceErrors: failures,
      };
    } catch (error) {
      failures[fetcher.name] = error.message;
      lastError = error;
      continue;
    }
  }

  const aggregate = new Error(
    chain.length === 0
      ? 'nenhuma fonte configurada (FEED_SOURCES vazio)'
      : `todas as fontes falharam: ${Object.entries(failures).map(([k, v]) => `${k}=${v}`).join(' | ')}`,
  );
  if (lastError) aggregate.cause = lastError;
  aggregate.status = lastError?.status ?? null;
  aggregate.code = lastError?.code ?? null;
  state.lastError = { message: aggregate.message, status: lastError?.status ?? null, at: new Date(nowMs).toISOString() };
  state.sourceErrors = failures;
  if (touchLastFetch) {
    state.lastFetchAt = new Date(nowMs).toISOString();
    await store.save(state).catch(() => {});
  }
  return { state, refreshed: false, reason: 'error', newCount: 0, error: aggregate, sourceErrors: failures };
}

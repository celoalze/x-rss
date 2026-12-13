// Orquestracao: a mesma funcao "refreshFeed" e usada pelo script do
// GitHub Actions e pelos endpoints da Vercel. Ela:
//  1. Respeita o intervalo minimo entre chamadas a API (economia de cota)
//  2. Busca so posts novos com since_id (nunca re-le o feed inteiro)
//  3. Em caso de erro, devolve o cache antigo intacto (stale) em vez de
//     derrubar o feed — leitores continuam recebendo os posts conhecidos

import { missingConfig } from './config.mjs';
import { compareIdsDesc, normalizeTweet } from './rss.mjs';
import { getBearerToken, getUserByUsername, getUserTweets } from './x-api.mjs';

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
  };
}

export function mergeItems(existing, incoming, maxStored) {
  const byId = new Map();
  for (const item of existing || []) byId.set(item.id, item);
  for (const item of incoming || []) byId.set(item.id, item); // versao nova sobrescreve (post editado)
  return [...byId.values()]
    .sort((a, b) => compareIdsDesc(a.id, b.id))
    .slice(0, maxStored);
}

export async function refreshFeed({ config, store, force = false, touchLastFetch = true, nowMs = Date.now() }) {
  const missing = missingConfig(config);
  let state = (await store.load()) || emptyState(config);

  // Sincroniza campos vindos do ambiente (trocar de conta nao mistura caches)
  if (state.username && config.username && state.username !== config.username && state.userId && !config.userId) {
    // username mudou e nao temos um userId confiavel para a conta nova:
    // zera a copia para nao vazar posts da conta antiga no feed novo
    state = emptyState(config);
  }
  if (config.username) state.username = config.username;
  if (config.userId && state.userId !== config.userId) {
    state.userId = config.userId;
    if (state.sinceId && !state.items.length) state.sinceId = null;
  }

  const intervalMs = config.refreshIntervalMinutes * 60_000;
  const cacheIsFresh =
    state.lastFetchAt && nowMs - new Date(state.lastFetchAt).getTime() < intervalMs;

  if (!force && cacheIsFresh && state.items.length > 0) {
    return { state, refreshed: false, reason: 'fresh', newCount: 0, error: null };
  }
  if (missing.length > 0) {
    const error = new Error(`configuracao faltando: ${missing.join(', ')}`);
    return { state, refreshed: false, reason: 'error', newCount: 0, error };
  }

  try {
    const token = await getBearerToken(config);

    // Resolve username -> userId UMA vez e cacheia (cada lookup e uma
    // leitura cobrada; userId fixo via X_USER_ID pula isso para sempre)
    if (!state.userId) {
      const user = await getUserByUsername(token, config.username, config);
      state.userId = user.id;
      state.username = user.username;
      state.author = {
        name: user.name,
        username: user.username,
        description: user.description || null,
        avatarUrl: user.profile_image_url || null,
      };
    } else if (!state.author && config.username) {
      state.author = { name: config.username, username: config.username, description: null, avatarUrl: null };
    }

    const incremental = Boolean(state.sinceId);
    const { tweets, includes, truncated } = await getUserTweets(
      token,
      state.userId,
      config,
      {
        sinceId: state.sinceId,
        maxResults: incremental ? 50 : config.initialMaxResults,
        maxPages: incremental ? 5 : 1,
      },
    );

    const freshItems = tweets.map((t) =>
      normalizeTweet(t, includes, state.author?.username || config.username),
    );

    const previousNewest = state.sinceId;
    state.items = mergeItems(state.items, freshItems, config.maxStoredItems);

    if (freshItems.length > 0) {
      const sortedDesc = [...freshItems].sort((a, b) => compareIdsDesc(a.id, b.id));
      const newestId = sortedDesc[0].id;
      if (truncated) {
        // Paramos no meio de paginas mais antigas: aponta o since_id para
        // logo antes do mais antigo coletado, para a proxima rodada
        // continuar daqui (o merge deduplica o que ja foi visto).
        const oldestId = sortedDesc[sortedDesc.length - 1].id;
        state.sinceId = (BigInt(oldestId) - 1n).toString();
      } else {
        state.sinceId = newestId;
      }
    }

    const changed = freshItems.length > 0;
    if (touchLastFetch || changed || !state.lastFetchAt) {
      state.lastFetchAt = new Date(nowMs).toISOString();
    }
    state.lastSuccessAt = new Date(nowMs).toISOString();
    state.lastError = null;

    await store.save(state).catch(() => {}); // persistir e best-effort aqui
    return {
      state,
      refreshed: true,
      reason: changed ? 'updated' : 'no-new-posts',
      newCount: changed ? freshItems.filter((i) => i.id !== previousNewest).length : 0,
      returnedCount: freshItems.length,
      error: null,
    };
  } catch (error) {
    state.lastError = {
      message: error.message,
      status: error.status ?? null,
      at: new Date(nowMs).toISOString(),
    };
    if (touchLastFetch) state.lastFetchAt = new Date(nowMs).toISOString();
    await store.save(state).catch(() => {});
    return { state, refreshed: false, reason: 'error', newCount: 0, error };
  }
}

// Endpoint do feed na Vercel: GET /rss.xml (via rewrite) ou GET /api/rss
// Regra de ouro: leitor de RSS NUNCA paga a conta da API do X.
//  - Cache fresco (< REFRESH_INTERVAL_MINUTES): serve o cache, zero API
//  - Cache velho: tenta 1 atualizacao incremental (desde o since_id)
//  - API falhou (429, sem creditos, timeout): serve o cache velho (stale)
//  - Sem cache nenhum: serve um RSS valido vazio (leitores nao descartam
//    o feed) em vez de um erro 5xx

import { getConfig } from '../lib/config.mjs';
import { refreshFeed } from '../lib/feed.mjs';
import { buildRssXml } from '../lib/rss.mjs';
import { createServerStore } from '../lib/store.mjs';

const config = getConfig();
const store = createServerStore(config);
let inflight = null;

function getFeedUrl(req) {
  if (config.siteUrl) return `${config.siteUrl}/rss.xml`;
  const host = req.headers?.host;
  return host ? `https://${host}/rss.xml` : null;
}

async function ensureFreshState(req) {
  if (!inflight) {
    inflight = refreshFeed({ config, store }).finally(() => {
      inflight = null;
    });
  }
  return inflight;
}

export default async function handler(req, res) {
  let result;
  try {
    result = await ensureFreshState(req);
  } catch (error) {
    result = { state: null, error };
  }

  const state = result?.state;
  const items = state?.items || [];
  const xml = buildRssXml({
    items,
    config,
    feedUrl: getFeedUrl(req),
    author: state?.author || null,
  });

  // ETag fraca por versao do cache: leitores que revalidam recebem 304
  // sem transferirmos o XML otra vez, e o CDN segura a funcao por ate
  // o intervalo de refresh.
  const etag = `"x-rss-${state?.sinceId || 'empty'}-${items.length}"`;
  const intervalSec = config.refreshIntervalMinutes * 60;

  if (req.headers?.['if-none-match'] === etag && items.length > 0) {
    res.statusCode = 304;
    res.setHeader('ETag', etag);
    return res.end();
  }

  res.statusCode = 200;
  res.setHeader('Content-Type', 'application/rss+xml; charset=utf-8');
  res.setHeader('ETag', etag);
  if (items.length > 0) {
    res.setHeader(
      'Cache-Control',
      `public, s-maxage=${intervalSec}, stale-while-revalidate=86400`,
    );
  } else {
    res.setHeader('Cache-Control', 'public, s-maxage=300, stale-while-revalidate=3600');
  }
  return res.end(xml);
}

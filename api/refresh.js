// Endpoint de atualizacao manual/agendada: GET /api/refresh
// Quem chama: Vercel Cron (diario no plano Hobby), GitHub Actions ou
// cron-job.org a cada 15/30/60 min. Se CRON_SECRET estiver definido,
// exige `Authorization: Bearer <CRON_SECRET>` (a Vercel envia isso
// automaticamente nos crons quando a variavel existe).
// ?force=1 pula a trava de intervalo (so com segredo valido).

import { getConfig } from '../lib/config.mjs';
import { refreshFeed } from '../lib/feed.mjs';
import { createServerStore } from '../lib/store.mjs';

const config = getConfig();
const store = createServerStore(config);

function isAuthorized(req) {
  if (!config.cronSecret) return true; // sem segredo: zela-se so pelo intervalo minimo
  const header = req.headers?.authorization || '';
  const provided = header.startsWith('Bearer ') ? header.slice(7) : req.headers?.['x-cron-secret'];
  return provided === config.cronSecret;
}

export default async function handler(req, res) {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');

  if (!isAuthorized(req)) {
    res.statusCode = 401;
    return res.end(JSON.stringify({ ok: false, error: 'nao autorizado (CRON_SECRET)' }));
  }

  const url = new URL(req.url || '/', 'https://localhost');
  const force = url.searchParams.get('force') === '1' && Boolean(config.cronSecret);
  const result = await refreshFeed({ config, store, force });

  const hasCache = (result.state?.items || []).length > 0;
  res.statusCode = result.reason === 'error' && !hasCache ? 502 : 200;
  return res.end(
    JSON.stringify(
      {
        ok: result.reason !== 'error',
        refreshed: result.refreshed,
        reason: result.reason,
        returnedPosts: result.returnedCount ?? 0,
        items: result.state?.items?.length ?? 0,
        sinceId: result.state?.sinceId || null,
        lastFetchAt: result.state?.lastFetchAt || null,
        lastSuccessAt: result.state?.lastSuccessAt || null,
        lastError: result.state?.lastError || (result.error ? result.error.message : null),
        source: result.source || result.state?.source || null,
        sourceErrors: result.sourceErrors || result.state?.sourceErrors || {},
        stale: result.reason === 'error' && hasCache,
      },
      null,
      2,
    ),
  );
}

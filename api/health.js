// Diagnostico rapido: GET /api/health — nunca expoe segredos.
// Util para conferir "por que meu feed nao atualiza?" sem abrir logs.

import { getConfig, missingConfig } from '../lib/config.mjs';
import { sourceNames } from '../lib/sources/index.mjs';
import { createServerStore } from '../lib/store.mjs';

const config = getConfig();
const store = createServerStore(config);

export default async function handler(req, res) {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');

  const state = await store.load().catch(() => null);
  const missing = missingConfig(config);

  res.statusCode = 200;
  return res.end(
    JSON.stringify(
      {
        ok: missing.length === 0,
        missingConfig: missing,
        username: config.username || null,
        hasUserId: Boolean(config.userId || state?.userId),
        auth: config.bearerToken
          ? 'bearer'
          : config.apiKey && config.apiSecret
            ? 'api-key+secret'
            : 'none',
        store: store.kind,
        kvConfigured: Boolean(config.kvUrl && config.kvToken),
        cronSecretConfigured: Boolean(config.cronSecret),
        refreshIntervalMinutes: config.refreshIntervalMinutes,
        sources: sourceNames(config),
        lastSuccessfulSource: state?.source || null,
        sourceErrors: state?.sourceErrors || {},
        items: state?.items?.length ?? 0,
        sinceId: state?.sinceId || null,
        lastFetchAt: state?.lastFetchAt || null,
        lastSuccessAt: state?.lastSuccessAt || null,
        lastError: state?.lastError || null,
      },
      null,
      2,
    ),
  );
}

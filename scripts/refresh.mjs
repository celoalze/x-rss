// Modo GitHub/local: busca posts novos no X e regrava rss.xml + data/state.json
// Rodado pelo GitHub Actions a cada 15/30/60 min (ver .github/workflows/refresh.yml)
// ou manualmente:  node --env-file=.env scripts/refresh.mjs

import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { getConfig } from '../lib/config.mjs';
import { refreshFeed } from '../lib/feed.mjs';
import { buildRssXml } from '../lib/rss.mjs';
import { FileStore } from '../lib/store.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

// Carrega .env local se existir (no GitHub Actions as variaveis vem dos
// Secrets/Variables e este arquivo nao existe — tudo certo).
try {
  if (existsSync(join(root, '.env'))) process.loadEnvFile?.();
} catch {
  /* .env invalido nunca deve derrubar o refresh */
}

const config = getConfig();
const statePath = join(root, 'data', 'state.json');
const rssPath = join(root, 'rss.xml');
const store = new FileStore(statePath);

// Aqui quem define o ritmo e o agendador (GitHub Actions a cada 15/30/60 min
// ou execucao manual). A trava de intervalo existe para proteger a cota
// quando leitores batem no endpoint da Vercel — nao para o script, que
// chamado a cada 15 min com trava de 30 min nunca atualizaria. O since_id
// garante que ciclos sem post novo custam zero leituras.
const result = await refreshFeed({ config, store, force: true, touchLastFetch: false });
const { state } = result;

if (result.reason === 'error') {
  console.error(`[x-rss] falha ao atualizar: ${result.error.message}`);
  for (const [name, msg] of Object.entries(result.sourceErrors || {})) {
    console.error(`[x-rss]   fonte ${name}: ${msg}`);
  }
  if (state.items.length > 0) {
    // Feed antigo continua valido: so avisa, nao quebra o agendamento
    console.warn(
      `[x-rss] servindo cache com ${state.items.length} posts (ultimo sucesso: ${state.lastSuccessAt || 'nunca'})`,
    );
    console.log('::warning title=x-rss::Todas as fontes falharam; feed mantido do cache.');
    process.exit(0);
  }
  console.error('[x-rss] sem cache utilizavel — verifique credenciais/cota.');
  process.exit(1);
}

// So regrava o rss.xml quando algo mudou de verdade. E isso que faz o
// workflow NAO criar commits vazios a cada 30 minutos.
const feedUrl =
  config.siteUrl ||
  (process.env.GITHUB_REPOSITORY_OWNER && process.env.GITHUB_REPOSITORY
    ? `https://${process.env.GITHUB_REPOSITORY_OWNER}.github.io/${process.env.GITHUB_REPOSITORY.split('/')[1]}/rss.xml`
    : null);
const xml = buildRssXml({ items: state.items, config, feedUrl, author: state.author });

let current = null;
try {
  current = await readFile(rssPath, 'utf8');
} catch {}
// lastBuildDate muda a cada geracao; ignora-lo na comparacao evita
// reescrever (e commitar) o rss.xml em ciclos sem posts novos
const stripBuildDate = (s) => s?.replace(/<lastBuildDate>[^<]*<\/lastBuildDate>/, '');
if (stripBuildDate(current) !== stripBuildDate(xml)) {
  await writeFile(rssPath, xml, 'utf8');
  console.log(`[x-rss] rss.xml atualizado (${state.items.length} posts no cache)`);
} else {
  console.log('[x-rss] sem posts novos — rss.xml inalterado');
}

for (const [name, msg] of Object.entries(result.sourceErrors || {})) {
  console.log(`[x-rss] fonte ${name} indisponivel: ${msg}`);
}
console.log(
  `[x-rss] ok: refreshed=${result.refreshed} reason=${result.reason} source=${result.source || state.source || '-'} since_id=${state.sinceId || '-'} total=${state.items.length}`,
);

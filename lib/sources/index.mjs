// Cadeia de fontes: tenta cada uma em ordem ate uma devolver posts.
// Padrao (gratis, sem token): ssr -> nitter/rss -> guest -> syndication.
// A fonte oficial entra automaticamente por ultimo se houver credenciais
// configuradas, ou na posicao que FEED_SOURCES indicar.

import { fetchViaGuest } from './guest.mjs';
import { fetchViaJina } from './jina.mjs';
import { fetchViaOfficial } from './official.mjs';
import { fetchViaRssTemplate } from './rssfeed.mjs';
import { fetchViaSyndication } from './syndication.mjs';
import { fetchProfileViaSsr } from './ssr.mjs';

export const DEFAULT_RSS_TEMPLATES = [
  'https://nitter.poast.org/{username}/rss',
  'https://nitter.privacyredirect.com/{username}/rss',
  'https://nitter.tiekoetter.com/{username}/rss',
  'https://nuku.trabun.org/{username}/rss',
  'https://nitter.catsarch.com/{username}/rss',
  'https://nitter.kareem.one/{username}/rss',
  'https://xcancel.com/{username}/rss',
];

function hasOfficialCredentials(config) {
  return Boolean(config.bearerToken || (config.apiKey && config.apiSecret));
}

export function sourceNames(config) {
  const names = [...config.sources];
  if (hasOfficialCredentials(config) && !names.includes('official')) names.push('official');
  return names;
}

// Cada fetcher: async ({username, sinceId, userId, author}) =>
//   itens[] | { items, userId?, author?, sinceId? }
export function buildFetchers(config) {
  const fetchers = [];

  for (const name of sourceNames(config)) {
    if (name === 'ssr') {
      fetchers.push({
        name: 'ssr',
        fetch: async ({ username }) => fetchProfileViaSsr(config, username),
      });
    } else if (name === 'nitter' || name === 'rss') {
      const templates = config.rssTemplates?.length ? config.rssTemplates : DEFAULT_RSS_TEMPLATES;
      for (const template of templates) {
        const host = (() => { try { return new URL(template).host; } catch { return template; } })();
        fetchers.push({
          name: `rss:${host}`,
          fetch: async ({ username }) => fetchViaRssTemplate(config, username, template),
        });
      }
    } else if (name === 'guest') {
      fetchers.push({
        name: 'guest',
        fetch: async ({ username }) => fetchViaGuest(config, username),
      });
    } else if (name === 'jina') {
      fetchers.push({
        name: 'jina',
        fetch: async ({ username }) => fetchViaJina(config, username),
      });
    } else if (name === 'syndication') {
      fetchers.push({
        name: 'syndication',
        fetch: async ({ username }) => fetchViaSyndication(config, username),
      });
    } else if (name === 'official') {
      fetchers.push({
        name: 'official',
        fetch: async (ctx) => fetchViaOfficial(config, ctx),
      });
    }
  }
  return fetchers;
}

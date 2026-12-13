// Fonte Syndication: timeline publica de embeds do X
// (cdn.syndication.twimg.com/timeline/profile). Historicamente retorna
// JSON com instructions/entries; em algumas redes vem vazio — a cadeia
// de fontes trata vazio como falha e segue para a proxima.

import { fetchText } from './http.mjs';
import { graphqlTweetToLegacy, legacyTweetToItem } from './legacy.mjs';

export function parseSyndicationTimeline(payload, fallbackUsername) {
  const items = [];
  const seen = new Set();

  function visit(node) {
    if (!node || typeof node !== 'object') return;
    const result = node.tweet_results?.result;
    if (result && (result.__typename === 'Tweet' || result.legacy || result.details)) {
      const legacy = graphqlTweetToLegacy(result.tweet || result);
      if (legacy?.id_str && !seen.has(String(legacy.id_str))) {
        seen.add(String(legacy.id_str));
        items.push(legacyTweetToItem(legacy, fallbackUsername));
      }
      return; // nao desce dentro do tweet (quotados ja tratados na conversao)
    }
    for (const value of Object.values(node)) {
      if (Array.isArray(value)) value.forEach(visit);
      else if (value && typeof value === 'object') visit(value);
    }
  }

  visit(payload);
  return items.filter((i) => i.id && i.text);
}

export async function fetchViaSyndication(config, username) {
  const params = new URLSearchParams({ screen_name: username, count: '20', lang: 'en' });
  const { status, text } = await fetchText(`https://cdn.syndication.twimg.com/timeline/profile?${params}`, {
    headers: { Accept: 'application/json' },
  });
  if (status !== 200) throw new Error(`Syndication: HTTP ${status}`);
  if (!text.trim()) throw new Error('Syndication: resposta vazia');
  let payload;
  try { payload = JSON.parse(text); } catch { throw new Error('Syndication: JSON invalido'); }
  const items = parseSyndicationTimeline(payload, username);
  if (items.length === 0) throw new Error('Syndication: nenhum tweet no payload');
  return items;
}

// Fonte RSS externa: instancia Nitter (/{user}/rss), RSSHub
// (/twitter/user/{user}) ou qualquer URL que devolva RSS de um perfil.
// O parser e propositalmente tolerante: so extrai id/data/texto/midia
// e valida se veio RSS de verdade (anti-bot devolve HTML, nao <item>).

import { fetchText } from './http.mjs';

export function decodeEntities(value) {
  return String(value ?? '')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&apos;', "'")
    .replaceAll('&amp;', '&');
}

function unwrapCdata(value) {
  const m = String(value ?? '').match(/<!\[CDATA\[([\s\S]*?)\]\]>/);
  return decodeEntities(m ? m[1] : value);
}

function tag(block, name) {
  const m = block.match(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`, 'i'));
  return m ? unwrapCdata(m[1]) : '';
}

function stripHtml(html) {
  return decodeEntities(
    String(html ?? '')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/p>/gi, '\n')
      .replace(/<[^>]+>/g, ''),
  ).replace(/\n{3,}/g, '\n\n').trim();
}

export function parseRssItems(xmlText, fallbackUsername) {
  const blocks = String(xmlText ?? '').match(/<item>[\s\S]*?<\/item>/gi) || [];
  const items = [];

  for (const block of blocks) {
    const link = tag(block, 'link');
    const guid = tag(block, 'guid');
    const idMatch = (link + ' ' + guid).match(/status\/(\d{10,})/) || (link + ' ' + guid).match(/\/(\d{15,})(?:[?#]|$)/);
    if (!idMatch) continue;
    const id = idMatch[1];

    const descriptionHtml = tag(block, 'description');
    const title = stripHtml(tag(block, 'title'));
    const text = stripHtml(descriptionHtml) || title;
    if (!text) continue;

    const pubDate = tag(block, 'pubDate');
    const date = pubDate ? new Date(pubDate) : null;

    const media = [];
    for (const img of descriptionHtml.matchAll(/<img[^>]+src="([^"]+)"/gi)) {
      media.push({ type: 'photo', url: decodeEntities(img[1]), previewUrl: decodeEntities(img[1]), alt: null, width: null, height: null });
    }
    const mediaContent = block.match(/<media:content[^>]+url="([^"]+)"/i);
    if (mediaContent && !media.some((m) => m.url === decodeEntities(mediaContent[1]))) {
      media.push({ type: 'photo', url: decodeEntities(mediaContent[1]), previewUrl: decodeEntities(mediaContent[1]), alt: null, width: null, height: null });
    }

    const authorFromLink = (link.match(/x\.com\/([^/]+)\/status\//) || [])[1];
    const creator = tag(block, 'dc:creator').replace(/^@/, '');

    items.push({
      id,
      text,
      createdAt: date && !Number.isNaN(date.getTime()) ? date.toISOString() : null,
      lang: null,
      authorUsername: authorFromLink || creator || fallbackUsername || null,
      authorName: null,
      media,
      metrics: null,
      urls: [],
      hashtags: [...text.matchAll(/#([\p{L}\p{N}_]+)/gu)].map((m) => m[1]),
      mediaShortUrls: [],
      inReplyToId: null,
      retweetOf: null,
      quoted: null,
      repliedTo: null,
    });
  }
  return items;
}

export async function fetchViaRssTemplate(config, username, template) {
  const url = template.replaceAll('{username}', encodeURIComponent(username));
  const { status, text } = await fetchText(url, {
    headers: { Accept: 'application/rss+xml, application/xml, text/xml, */*' },
  });
  if (status !== 200) throw new Error(`RSS ${url}: HTTP ${status}`);
  if (!/<rss[\s>]|<feed[\s>]/i.test(text.slice(0, 2000))) {
    throw new Error(`RSS ${url}: nao retornou RSS (anti-bot/bloqueio?)`);
  }
  const items = parseRssItems(text, username);
  if (items.length === 0) throw new Error(`RSS ${url}: nenhum item com id valido`);
  return items;
}

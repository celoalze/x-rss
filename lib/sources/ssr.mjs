// Fonte SSR: a pagina publica do perfil (https://x.com/<user>, sem login)
// traz embutidos no HTML os tweets recentes em JSON escapado
// (full_text, rest_id, counts, media_entities2...). E hoje a fonte
// gratuita mais confiavel: nao precisa token, chave nem cookie.
// Fragilidade assumida: se o X mudar o payload, o parser volta vazio
// e a cadeia de fontes (lib/sources/index.mjs) assume as proximas.

import { fetchText, unescapeJsonString } from './http.mjs';

const TWEET_ANCHOR = /\\"rest_id\\":\\"(\d{10,})\\",\\"result\\":\{\\"__isTweetResult\\"/g;

function firstGroup(text, regex) {
  const m = text.match(regex);
  return m ? m[1] : null;
}

function parseMedia(windowText, fullText) {
  const media = [];
  const shortUrls = [];
  for (const match of windowText.matchAll(/\\"media_url_https\\":\\"([^"\\]+)\\"/g)) {
    const pos = match.index;
    const from = Math.max(0, pos - 400);
    const around = windowText.slice(from, pos + 600);
    const type = firstGroup(around.slice(pos - from), /\\"type\\":\\"(photo|video|animated_gif)\\"/)
      || firstGroup(around, /\\"type\\":\\"(photo|video|animated_gif)\\"/)
      || 'photo';
    const width = firstGroup(around, /\\"original_info\\":\{\\"height\\":\d+,\\"width\\":(\d+)\}/);
    const height = firstGroup(around, /\\"original_info\\":\{\\"height\\":(\d+),\\"width\\":\d+\}/);
    const url = unescapeJsonString(match[1]);
    media.push({
      type,
      url: type === 'photo' ? url : null,
      previewUrl: url,
      alt: null,
      width: width ? Number(width) : null,
      height: height ? Number(height) : null,
    });
    const indices = around.match(/\\"indices\\":\[(\d+),(\d+)\]/);
    if (indices && fullText) {
      const short = fullText.slice(Number(indices[1]), Number(indices[2]));
      if (short.startsWith('http')) shortUrls.push(short);
    }
  }
  return { media, shortUrls };
}

function parseEntityBlock(windowText, blockName) {
  const start = windowText.indexOf(`\\"${blockName}\\"`);
  if (start < 0) return '';
  return windowText.slice(start, start + 4000);
}

export function parseProfileSsr(html, fallbackUsername) {
  const anchors = [...html.matchAll(TWEET_ANCHOR)];
  const byId = new Map();

  anchors.forEach((anchor, i) => {
    const id = anchor[1];
    if (byId.has(id)) return;
    const start = anchor.index;
    const end = anchors[i + 1]?.index ?? start + 30000;
    const w = html.slice(start, Math.min(end, start + 30000));

    // Captura lazy ancorada no proximo campo: gulosa ela comeria os
    // delimitadores \" escapados do restante do payload.
    const fullTextRaw = firstGroup(w, /\\"full_text\\":\\"((?:[^\\]|\\.)*?)\\",\\"hashtag_entities\\":/);
    if (!fullTextRaw) return;
    const text = unescapeJsonString(fullTextRaw);

    const createdMs = firstGroup(w, /\\"created_at_ms\\":(\d+)/);
    const createdAt = createdMs
      ? new Date(Number(createdMs)).toISOString()
      : (() => { const c = firstGroup(w, /\\"created_at\\":\\"([^"\\]+)\\"/); const d = c ? new Date(unescapeJsonString(c)) : null; return d && !Number.isNaN(d.getTime()) ? d.toISOString() : null; })();

    const hashtagBlock = parseEntityBlock(w, 'hashtag_entities');
    const hashtags = [...hashtagBlock.matchAll(/\\"text\\":\\"([^"\\]+)\\"/g)]
      .map((m) => unescapeJsonString(m[1]))
      .filter(Boolean)
      .slice(0, 20);

    const urlBlock = parseEntityBlock(w, 'url_entities');
    const urls = [];
    for (const chunk of urlBlock.split('\\},{')) {
      const url = firstGroup(chunk, /\\"url\\":\\"((?:[^\\]|\\.)*?)\\"/);
      if (!url) continue;
      urls.push({
        url: unescapeJsonString(url),
        displayUrl: unescapeJsonString(firstGroup(chunk, /\\"display_url\\":\\"((?:[^\\]|\\.)*?)\\"/) || url),
        expandedUrl: unescapeJsonString(firstGroup(chunk, /\\"expanded_url\\":\\"((?:[^\\]|\\.)*?)\\"/) || url),
      });
      if (urls.length >= 10) break;
    }

    const { media, shortUrls } = parseMedia(w, text);
    const num = (field) => {
      const v = firstGroup(w, new RegExp(`\\\\"${field}\\\\"\\:(\\d+)`));
      return v ? Number(v) : 0;
    };

    byId.set(id, {
      id,
      text,
      createdAt,
      lang: firstGroup(w, /\\"lang\\":\\"([a-z]{2})\\"/),
      authorUsername: unescapeJsonString(firstGroup(w, /\\"screen_name\\":\\"([^"\\]+)\\"/) || fallbackUsername || ''),
      authorName: unescapeJsonString(firstGroup(w, /\\"name\\":\\"((?:[^\\]|\\.)*?)\\",\\"screen_name\\":/) || ''),
      media,
      metrics: {
        likes: num('favorite_count'),
        retweets: num('retweet_count'),
        replies: num('reply_count'),
      },
      urls,
      hashtags,
      mediaShortUrls: shortUrls,
      inReplyToId: firstGroup(w, /\\"in_reply_to_status_id_str\\":\\"(\d+)\\"/),
      retweetOf: null,
      quoted: null,
      repliedTo: null,
    });
  });

  return [...byId.values()];
}

export async function fetchProfileViaSsr(config, username) {
  const base = (config.ssrBaseUrl || 'https://x.com').replace(/\/+$/, '');
  const { status, text } = await fetchText(`${base}/${encodeURIComponent(username)}`, {
    headers: { Accept: 'text/html,application/xhtml+xml' },
  });
  if (status === 403 || status === 429) {
    throw new Error(`SSR x.com/${username}: HTTP ${status} (bloqueio/bot-wall)`);
  }
  if (status !== 200) throw new Error(`SSR x.com/${username}: HTTP ${status}`);
  const items = parseProfileSsr(text, username);
  if (items.length === 0) {
    throw new Error('SSR: nenhum tweet no HTML do perfil (layout mudou ou bloqueio silencioso)');
  }
  return items;
}

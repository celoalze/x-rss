// Fonte Jina Reader: https://r.jina.ai/https://x.com/<user>
// A infraestrutura deles busca/renderiza a pagina (com navegador real),
// entao funciona mesmo de IPs de datacenter que o X bloqueia direto.
// Limitacoes honestas: o markdown nao traz IDs nem datas dos posts.
//  - ID sintetico estavel = hash do texto (leitores deduplicam igual)
//  - createdAt fica null aqui; o merge preserva a data de primeira
//    vista gravada no cache (precisao ~ intervalo do polling)

import { createHash } from 'node:crypto';
import { extractStatusId, stripMarkdownLinks } from '../text.mjs';
import { fetchText } from './http.mjs';

function syntheticId(text) {
  const hex = createHash('sha256').update(text).digest('hex').slice(0, 15);
  return BigInt(`0x${hex}`).toString();
}

export function parseJinaProfile(markdown, username) {
  const lines = String(markdown ?? '').split('\n');
  const headingIdx = lines.findIndex((l) => /^#{1,6}\s+.*posts\s*$/i.test(l.trim()));
  if (headingIdx < 0) return [];
  const section = lines.slice(headingIdx + 1).join('\n');

  // Bullets comecam com "*   " (formato observado do Jina para listas)
  const bullets = section.split(/\n\*\s+/).slice(1);
  const items = [];

  for (const raw of bullets) {
    const media = [];
    for (const img of raw.matchAll(/!\[[^\]]*\]\((https?:\/\/[^)\s]+)\)/g)) {
      media.push({ type: 'photo', url: null, previewUrl: img[1], alt: null, width: null, height: null });
    }
    // O formato do Jina varia: alguns bullets comecam com links
    // [](status/ID) de engajamento — deles extraimos o ID real do post
    const statusId = extractStatusId(raw);
    const text = stripMarkdownLinks(raw);
    if (!text) continue;
    items.push({
      id: statusId || syntheticId(text),
      syntheticId: !statusId,
      text,
      createdAt: null,
      lang: null,
      authorUsername: username,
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

export async function fetchViaJina(config, username) {
  const base = (config.jinaBaseUrl || 'https://r.jina.ai').replace(/\/+$/, '');
  const { status, text } = await fetchText(`${base}/https://x.com/${encodeURIComponent(username)}`, {
    headers: { Accept: 'text/plain, text/markdown' },
    timeoutMs: 30_000,
  });
  if (status !== 200) throw new Error(`Jina: HTTP ${status}`);
  const items = parseJinaProfile(text, username);
  if (items.length === 0) throw new Error('Jina: nenhum post no markdown retornado');
  return items;
}

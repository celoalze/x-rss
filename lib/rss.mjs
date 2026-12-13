// Transformacao dos posts da X API em itens RSS 2.0 validos.
// Regras pensadas para o feed "nao quebrar":
//  - Todo texto passa por escapeXml (post com <, &, aspas nunca invalida o XML)
//  - guid estavel = URL do post (leitores deduplicam mesmo se o feed for
//    regenerado do zero)
//  - pubDate sempre a partir de created_at real do post

export function escapeXml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

// IDs do X sao snowflakes de 64 bits: comparacao numerica exige BigInt
// (Number perderia precisao e baguncaria a ordem).
export function compareIdsDesc(a, b) {
  const x = BigInt(a);
  const y = BigInt(b);
  return x === y ? 0 : x > y ? -1 : 1;
}

export function postUrl(username, id) {
  return `https://x.com/${username || 'i'}/status/${id}`;
}

function indexById(list) {
  const map = new Map();
  for (const item of list || []) if (item?.id) map.set(item.id, item);
  return map;
}

function normalizeMedia(tweet, mediaByKey) {
  const keys = tweet?.attachments?.media_keys || [];
  const out = [];
  for (const key of keys) {
    const m = mediaByKey.get(key);
    if (!m) continue;
    out.push({
      type: m.type,
      url: m.type === 'photo' ? m.url || null : null,
      previewUrl: m.preview_image_url || m.url || null,
      alt: m.alt_text || null,
      width: m.width || null,
      height: m.height || null,
    });
  }
  return out;
}

function slimTweet(t, { mediaByKey, usersById }) {
  if (!t) return null;
  const author = usersById.get(t.author_id);
  return {
    id: t.id,
    text: t.text || '',
    createdAt: t.created_at || null,
    authorUsername: author?.username || null,
    authorName: author?.name || null,
    media: normalizeMedia(t, mediaByKey),
    metrics: t.public_metrics
      ? {
          likes: t.public_metrics.like_count ?? 0,
          retweets: t.public_metrics.retweet_count ?? 0,
          replies: t.public_metrics.reply_count ?? 0,
        }
      : null,
  };
}

// Converte a resposta crua da API num item "slim" e estavel para guardar
// no cache (data/state.json). Guardar so o slim mantem o arquivo pequeno
// e evita que mudancas no formato bruto da API quebrem feeds antigos.
export function normalizeTweet(tweet, includes, fallbackUsername) {
  const tweetsById = indexById(includes?.tweets);
  // Midia e identificada por media_key (nao tem campo id)
  const mediaByKey = new Map(
    (includes?.media || []).filter((m) => m?.media_key).map((m) => [m.media_key, m]),
  );
  const usersById = indexById(includes?.users);

  const author = usersById.get(tweet.author_id);
  const refs = Array.isArray(tweet.referenced_tweets) ? tweet.referenced_tweets : [];
  const refOf = (type) => refs.find((r) => r.type === type);
  const retweetRef = refOf('retweeted');
  const quotedRef = refOf('quoted');
  const selfRef = refOf('replied_to');

  const retweeted = retweetRef ? slimTweet(tweetsById.get(retweetRef.id), { mediaByKey, usersById }) : null;
  const quoted = quotedRef ? slimTweet(tweetsById.get(quotedRef.id), { mediaByKey, usersById }) : null;
  const repliedTo = selfRef ? slimTweet(tweetsById.get(selfRef.id), { mediaByKey, usersById }) : null;

  // Num RT, o texto util e o do post original (o da API vem truncado
  // com "RT @user: ... https://t.co/...")
  const effective = retweeted || null;
  const text = effective ? effective.text : tweet.text || '';

  return {
    id: tweet.id,
    text,
    createdAt: tweet.created_at || null,
    lang: tweet.lang || null,
    authorUsername: author?.username || fallbackUsername || null,
    authorName: author?.name || null,
    media: effective?.media?.length ? effective.media : normalizeMedia(tweet, mediaByKey),
    metrics: tweet.public_metrics
      ? {
          likes: tweet.public_metrics.like_count ?? 0,
          retweets: tweet.public_metrics.retweet_count ?? 0,
          replies: tweet.public_metrics.reply_count ?? 0,
        }
      : null,
    urls: (tweet.entities?.urls || []).map((u) => ({
      url: u.url,
      displayUrl: u.display_url || u.expanded_url || u.url,
      expandedUrl: u.expanded_url || u.url,
    })),
    // t.co das fotos/videos anexados: somem do texto (midia vai embutida)
    mediaShortUrls: (tweet.entities?.media || []).map((m) => m.url).filter(Boolean),
    hashtags: (tweet.entities?.hashtags || []).map((h) => h.tag).filter(Boolean),
    inReplyToId: null,
    // RT / quote / reply guardados de forma enxuta para montar o HTML
    retweetOf: retweeted,
    quoted,
    repliedTo,
  };
}

// --- HTML do item -----------------------------------------------------

function linkifyHashtagsAndMentions(escapedHtml) {
  // Roda sobre texto ja escapado; os hrefs gerados aqui nao contem
  // '#' nem '@' no comeco de token, entao nao ha loop de substituicao.
  return escapedHtml
    .replace(/(^|[\s(])#([\p{L}\p{N}_]+)/gu, '$1<a href="https://x.com/hashtag/$2">#$2</a>')
    .replace(/(^|[\s(])@([A-Za-z0-9_]{1,15})/g, '$1<a href="https://x.com/$2">@$2</a>');
}

export function tweetTextToHtml(item) {
  let html = escapeXml(item.text);

  // Remove os links t.co de midia anexada (a midia vai embutida como <img>).
  // Na API, o t.co da foto vive em entities.media, nao em entities.urls —
  // por isso removemos tambem direto do texto.
  const mediaShortUrls = new Set(item.mediaShortUrls || []);
  for (const shortUrl of mediaShortUrls) {
    html = html.replaceAll(escapeXml(shortUrl), '');
  }
  const mediaUrls = new Set(
    (item.media || []).map((m) => m.url).filter(Boolean),
  );
  for (const link of item.urls || []) {
    if (mediaShortUrls.has(link.url) || mediaUrls.has(link.expandedUrl)) {
      html = html.replaceAll(escapeXml(link.url), '');
      continue;
    }
    // http(s) curtos do tipo https://t.co/xxxx viram link com a URL real
    if (/^https?:\/\/t\.co\//.test(link.url)) {
      html = html.replaceAll(
        escapeXml(link.url),
        `<a href="${escapeXml(link.expandedUrl)}">${escapeXml(link.displayUrl)}</a>`,
      );
    }
  }

  html = linkifyHashtagsAndMentions(html);
  return html.replace(/\n/g, '<br>\n');
}

function mediaHtml(item) {
  const parts = [];
  for (const m of item.media || []) {
    const src = m.type === 'photo' ? m.url : m.previewUrl;
    if (!src) continue;
    const alt = escapeXml(m.alt || 'imagem do post');
    parts.push(
      `<p><img src="${escapeXml(src)}" alt="${alt}" loading="lazy"></p>`,
    );
    if (m.type === 'video' || m.type === 'animated_gif') {
      parts.push(
        `<p><a href="${escapeXml(postUrl(item.authorUsername, item.id))}">▶ assistir no X</a></p>`,
      );
    }
  }
  return parts.join('\n');
}

function shortBlock(t, label) {
  if (!t) return '';
  const who = t.authorUsername ? `@${t.authorUsername}` : 'conta desconhecida';
  const link = t.authorUsername && t.id ? postUrl(t.authorUsername, t.id) : '#';
  const text = escapeXml((t.text || '').slice(0, 280)).replace(/\n/g, '<br>\n');
  return `<blockquote><p><strong>${label} ${escapeXml(who)}:</strong><br>${text}</p><p><a href="${escapeXml(link)}">ver no X</a></p></blockquote>`;
}

export function itemContentHtml(item) {
  const parts = [];
  if (item.retweetOf) {
    const who = item.retweetOf.authorUsername ? `@${item.retweetOf.authorUsername}` : 'alguem';
    parts.push(`<p><strong>RT ${escapeXml(who)}:</strong></p>`);
  }
  parts.push(`<p>${tweetTextToHtml(item)}</p>`);
  parts.push(mediaHtml(item));
  if (item.quoted) parts.push(shortBlock(item.quoted, 'Em resposta/citando:'));
  if (item.repliedTo && !item.retweetOf) parts.push(shortBlock(item.repliedTo, 'Em resposta a:'));
  if (item.metrics) {
    parts.push(
      `<p>♥ ${item.metrics.likes} · 🔁 ${item.metrics.retweets} · 💬 ${item.metrics.replies}</p>`,
    );
  }
  parts.push(
    `<p><a href="${escapeXml(postUrl(item.authorUsername, item.id))}">Ver post no X</a></p>`,
  );
  return parts.filter(Boolean).join('\n');
}

function itemTitle(item) {
  const firstLine = (item.text || '')
    .split('\n')
    .map((s) => s.trim())
    .find(Boolean) || '';
  const clean = firstLine.replace(/https?:\/\/t\.co\/\S+/g, '').trim();
  const base = (clean || `Post de @${item.authorUsername || 'X'}`).slice(0, 120);
  return item.retweetOf ? `RT: ${base}` : base;
}

// --- Feed completo ------------------------------------------------------

export function buildRssXml({ items, config, feedUrl, author = null, generatedAt = new Date() }) {
  const username = author?.username || config.username || null;
  const channelTitle =
    config.feedTitle || (username ? `Posts de @${username} no X` : 'Posts no X');
  const channelLink = username ? `https://x.com/${username}` : 'https://x.com';
  const description =
    config.feedDescription ||
    (author?.description
      ? `${author.description} (via x-rss)`
      : username
        ? `Ultimos posts de @${username} no X/Twitter, gerados automaticamente.`
        : 'Ultimos posts no X/Twitter, gerados automaticamente.');
  const selfLink = feedUrl ? `\n    <atom:link href="${escapeXml(feedUrl)}" rel="self" type="application/rss+xml"/>` : '';

  const itemXml = (items || []).slice(0, config.maxFeedItems).map((item) => {
    const link = postUrl(item.authorUsername || username, item.id);
    const pubDate = item.createdAt ? new Date(item.createdAt).toUTCString() : generatedAt.toUTCString();
    const firstPhoto = (item.media || []).find((m) => m.type === 'photo' && m.url);
    const enclosure = firstPhoto
      ? `\n      <enclosure url="${escapeXml(firstPhoto.url)}" type="image/jpeg" length="0"/>`
      : '';
    const mediaTag = firstPhoto
      ? `\n      <media:content url="${escapeXml(firstPhoto.url)}" medium="image" type="image/jpeg"/>`
      : '';
    return `    <item>
      <title>${escapeXml(itemTitle(item))}</title>
      <link>${escapeXml(link)}</link>
      <guid isPermaLink="true">${escapeXml(link)}</guid>
      <pubDate>${pubDate}</pubDate>
      <dc:creator>${escapeXml(item.authorUsername ? `@${item.authorUsername}` : username || 'X')}</dc:creator>
      <description>${escapeXml(itemContentHtml(item))}</description>${enclosure}${mediaTag}
    </item>`;
  });

  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:media="http://search.yahoo.com/mrss/">
  <channel>
    <title>${escapeXml(channelTitle)}</title>
    <link>${escapeXml(channelLink)}</link>
    <description>${escapeXml(description)}</description>
    <language>${escapeXml(config.language)}</language>
    <lastBuildDate>${generatedAt.toUTCString()}</lastBuildDate>${selfLink}
${itemXml.join('\n')}
  </channel>
</rss>
`;
}

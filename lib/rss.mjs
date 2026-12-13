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

// Texto puro do post: nenhuma tag HTML e gerada aqui.
//  - t.co de midia anexada sai do texto (foto/video nao entram no feed)
//  - demais t.co viram a URL real, como texto simples
export function tweetTextToPlain(item) {
  let text = String(item.text || '');

  const mediaShortUrls = new Set(item.mediaShortUrls || []);
  for (const shortUrl of mediaShortUrls) {
    text = text.replaceAll(shortUrl, '');
  }
  const mediaUrls = new Set(
    (item.media || []).map((m) => m.url).filter(Boolean),
  );
  for (const link of item.urls || []) {
    if (mediaShortUrls.has(link.url) || mediaUrls.has(link.expandedUrl)) {
      text = text.replaceAll(link.url, '');
      continue;
    }
    if (/^https?:\/\/t\.co\//.test(link.url)) {
      text = text.replaceAll(link.url, link.expandedUrl);
    }
  }
  return text.trim();
}

// Descricao enxuta por design: texto puro do post, sem nenhuma tag HTML,
// imagem ou video. O <link> do item ja aponta para o post completo no X.
export function itemDescriptionText(item) {
  const text = tweetTextToPlain(item);
  if (item.retweetOf) {
    const who = item.retweetOf.authorUsername ? `@${item.retweetOf.authorUsername}` : 'alguem';
    return `RT ${who}: ${text}`;
  }
  return text;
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
    return `    <item>
      <title>${escapeXml(itemTitle(item))}</title>
      <link>${escapeXml(link)}</link>
      <guid isPermaLink="true">${escapeXml(link)}</guid>
      <pubDate>${pubDate}</pubDate>
      <dc:creator>${escapeXml(item.authorUsername ? `@${item.authorUsername}` : username || 'X')}</dc:creator>
      <description>${escapeXml(itemDescriptionText(item))}</description>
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

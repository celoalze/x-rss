// Converte o formato "legacy" de tweet (v1.1 guest, syndication e afins)
// para o mesmo item slim que a fonte oficial produz (ver lib/rss.mjs).
// Assim cache, RSS e deduplicacao funcionam igual para qualquer fonte.

export function parseLegacyDate(value) {
  if (!value) return null;
  if (typeof value === 'number') return new Date(value).toISOString();
  // "Sun Dec 13 03:18:08 +0000 2026"
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function slimMediaFromLegacy(tweet) {
  const entities = tweet.extended_entities?.media || tweet.entities?.media || [];
  return entities.map((m) => ({
    type: m.type === 'animated_gif' ? 'animated_gif' : m.type === 'video' ? 'video' : 'photo',
    url: m.type === 'photo' ? m.media_url_https || m.media_url || null : null,
    previewUrl: m.media_url_https || m.media_url || null,
    alt: m.alt_text || null,
    width: m.original_info?.width || m.sizes?.large?.w || null,
    height: m.original_info?.height || m.sizes?.large?.h || null,
  }));
}

function slimLegacy(tweet) {
  if (!tweet) return null;
  return {
    id: tweet.id_str || String(tweet.id || ''),
    text: tweet.full_text || tweet.text || '',
    createdAt: parseLegacyDate(tweet.created_at_ms || tweet.created_at),
    authorUsername: tweet.user?.screen_name || null,
    authorName: tweet.user?.name || null,
    media: slimMediaFromLegacy(tweet),
    metrics: {
      likes: tweet.favorite_count ?? 0,
      retweets: tweet.retweet_count ?? 0,
      replies: tweet.reply_count ?? 0,
    },
  };
}

export function legacyTweetToItem(tweet, fallbackUsername) {
  const retweeted = tweet.retweeted_status ? slimLegacy(tweet.retweeted_status) : null;
  const quoted = tweet.quoted_status ? slimLegacy(tweet.quoted_status) : null;
  const effectiveText = retweeted ? retweeted.text : tweet.full_text || tweet.text || '';
  const entities = tweet.entities || {};

  return {
    id: tweet.id_str || String(tweet.id || ''),
    text: effectiveText,
    createdAt: parseLegacyDate(tweet.created_at_ms || tweet.created_at),
    lang: tweet.lang || null,
    authorUsername: tweet.user?.screen_name || fallbackUsername || null,
    authorName: tweet.user?.name || null,
    media: retweeted?.media?.length ? retweeted.media : slimMediaFromLegacy(tweet),
    metrics: {
      likes: tweet.favorite_count ?? 0,
      retweets: tweet.retweet_count ?? 0,
      replies: tweet.reply_count ?? 0,
    },
    urls: (entities.urls || []).map((u) => ({
      url: u.url,
      displayUrl: u.display_url || u.expanded_url || u.url,
      expandedUrl: u.expanded_url || u.url,
    })),
    hashtags: (entities.hashtags || []).map((h) => h.text).filter(Boolean),
    mediaShortUrls: (entities.media || []).map((m) => m.url).filter(Boolean),
    inReplyToId: tweet.in_reply_to_status_id_str || null,
    retweetOf: retweeted,
    quoted,
    repliedTo: null,
  };
}

// Tweet no formato GraphQL (syndication): result.{core,details,counts,
// legacy, media_entities2, retweeted_status_result, quoted_status_result}
export function graphqlTweetToLegacy(result) {
  if (!result || typeof result !== 'object') return null;
  const legacy = result.legacy || {};
  const details = result.details || {};
  const counts = result.counts || {};
  const userResult = result.core?.user_results?.result;
  const userCore = userResult?.core || {};
  const media = (result.media_entities2 || legacy.entities?.media || []).map((m) => ({
    type: m.type,
    media_url_https: m.media_url_https || m.media_url,
    url: (legacy.entities?.media || []).find((e) => e.expanded_url === m.expanded_url)?.url || null,
    original_info: m.original_info,
    indices: m.indices,
  }));

  const nested = (res) => {
    const r = res?.result;
    if (!r) return null;
    // quoted/retweeted podem vir como TweetResult ou Tweet "unificado"
    const inner = r.tweet || r;
    return graphqlTweetToLegacy(inner);
  };

  return {
    id_str: result.rest_id || legacy.id_str,
    full_text: details.full_text || legacy.full_text || legacy.text,
    created_at: details.created_at ? new Date(details.created_at).toISOString() : legacy.created_at,
    created_at_ms: details.created_at_ms || null,
    lang: legacy.lang || null,
    favorite_count: counts.favorite_count ?? legacy.favorite_count ?? 0,
    retweet_count: counts.retweet_count ?? legacy.retweet_count ?? 0,
    reply_count: counts.reply_count ?? legacy.reply_count ?? 0,
    quote_count: counts.quote_count ?? legacy.quote_count ?? 0,
    in_reply_to_status_id_str: legacy.in_reply_to_status_id_str || null,
    user: {
      screen_name: userCore.screen_name || userResult?.screen_name || legacy.user?.screen_name,
      name: userCore.name || userResult?.name || legacy.user?.name,
    },
    entities: {
      urls: details.url_entities || legacy.entities?.urls || [],
      hashtags: details.hashtag_entities || legacy.entities?.hashtags || [],
      media: media.map((m) => ({
        type: m.type,
        media_url_https: m.media_url_https,
        media_url: m.media_url_https,
        url: m.url,
        original_info: m.original_info,
      })),
    },
    retweeted_status: nested(result.retweeted_status_result),
    quoted_status: nested(result.quoted_status_result),
  };
}

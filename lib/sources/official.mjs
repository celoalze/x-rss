// Fonte oficial (X API v2): continua disponivel e e a mais confiavel —
// mas no modelo pay-per-use atual, e tambem a unica que pode custar
// creditos. Fica por ultimo na cadeia padrao; use FEED_SOURCES para
// coloca-la primeiro se um dia migrar o app para pay-per-use.

import { normalizeTweet } from '../rss.mjs';
import { getBearerToken, getUserByUsername, getUserTweets } from '../x-api.mjs';

export async function fetchViaOfficial(config, { sinceId = null, userId = null, author = null } = {}) {
  const token = await getBearerToken(config);
  let resolvedUserId = userId || config.userId || null;
  let resolvedAuthor = author;

  if (!resolvedUserId) {
    if (!config.username) throw new Error('API oficial: defina X_USERNAME ou X_USER_ID');
    const user = await getUserByUsername(token, config.username, config);
    resolvedUserId = user.id;
    resolvedAuthor = {
      name: user.name,
      username: user.username,
      description: user.description || null,
      avatarUrl: user.profile_image_url || null,
    };
  } else if (!resolvedAuthor && config.username) {
    resolvedAuthor = { name: config.username, username: config.username, description: null, avatarUrl: null };
  }

  const incremental = Boolean(sinceId);
  const { tweets, includes, truncated } = await getUserTweets(token, resolvedUserId, config, {
    sinceId,
    maxResults: incremental ? 50 : config.initialMaxResults,
    maxPages: incremental ? 5 : 1,
  });

  const items = tweets.map((t) =>
    normalizeTweet(t, includes, resolvedAuthor?.username || config.username),
  );

  let nextSinceId = null;
  if (items.length) {
    const ids = items.map((i) => BigInt(i.id)).sort((a, b) => (a > b ? -1 : a < b ? 1 : 0));
    nextSinceId = truncated
      ? (ids[ids.length - 1] - 1n).toString()
      : ids[0].toString();
  }

  return { items, userId: resolvedUserId, author: resolvedAuthor, sinceId: nextSinceId };
}

// Fonte Guest: fluxo nao-autenticado da API web v1.1
// (POST /1.1/guest/activate.json -> GET /1.1/statuses/user_timeline.json).
// Precisa de um Bearer "guest" publico do web client: tenta extrair dos
// bundles JS atuais do x.com; o usuario pode fixar um via X_GUEST_BEARER.
// Best-effort: se o X rotacionar tudo, esta fonte falha e a cadeia segue.

import { fetchText } from './http.mjs';
import { legacyTweetToItem } from './legacy.mjs';

const BEARER_RE = /AAAAAAAAAAAAAAAAAAAAA[A-Za-z0-9%]{30,160}/;

async function extractWebBearer() {
  const home = await fetchText('https://x.com/', { headers: { Accept: 'text/html' } });
  const direct = home.text.match(BEARER_RE);
  if (direct) return direct[0];

  const entryUrls = [...new Set(
    [...home.text.matchAll(/\/\/abs\.twimg\.com\/[^"'\s]+\.js/g)].map((m) => `https:${m[0]}`),
  )].slice(0, 3);
  const queue = [...entryUrls];
  const seen = new Set(queue);

  while (queue.length && seen.size <= 12) {
    const url = queue.shift();
    try {
      const { text } = await fetchText(url, { timeoutMs: 20_000 });
      const found = text.match(BEARER_RE);
      if (found) return found[0];
      for (const chunk of text.matchAll(/abs\.twimg\.com\/[^"'\s]+\.js/g)) {
        const full = `https://${chunk[0]}`;
        if (!seen.has(full)) { seen.add(full); queue.push(full); }
      }
    } catch { /* proximo chunk */ }
  }
  return null;
}

export async function fetchViaGuest(config, username) {
  const bearer = config.guestBearer || (await extractWebBearer());
  if (!bearer) throw new Error('Guest: nao consegui extrair o bearer do web client (defina X_GUEST_BEARER)');

  const activation = await fetchText('https://api.x.com/1.1/guest/activate.json', {
    method: 'POST',
    headers: { Authorization: `Bearer ${bearer}`, 'Content-Type': 'application/json' },
    body: '{}',
  });
  let guestToken = null;
  try { guestToken = JSON.parse(activation.text).guest_token; } catch {}
  if (!guestToken) throw new Error(`Guest: activate HTTP ${activation.status}`);

  const params = new URLSearchParams({
    screen_name: username,
    count: '20',
    tweet_mode: 'extended',
    include_rts: 'true',
    trim_user: 'false',
  });
  const timeline = await fetchText(`https://api.x.com/1.1/statuses/user_timeline.json?${params}`, {
    headers: {
      Authorization: `Bearer ${bearer}`,
      'X-Guest-Token': String(guestToken),
      Accept: 'application/json',
    },
  });
  if (timeline.status !== 200) throw new Error(`Guest: user_timeline HTTP ${timeline.status}`);
  const tweets = JSON.parse(timeline.text);
  if (!Array.isArray(tweets) || tweets.length === 0) throw new Error('Guest: timeline vazia');
  return tweets.map((t) => legacyTweetToItem(t, username)).filter((i) => i.id);
}

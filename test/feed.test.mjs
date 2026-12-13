import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';

import { getConfig } from '../lib/config.mjs';
import { mergeItems, refreshFeed } from '../lib/feed.mjs';
import { buildRssXml, compareIdsDesc, escapeXml, normalizeTweet } from '../lib/rss.mjs';
import { MemoryStore } from '../lib/store.mjs';

const baseEnv = {
  X_USERNAME: 'voce',
  X_BEARER_TOKEN: 'token-de-teste',
  X_USER_ID: '4242',
};

test('escapeXml neutraliza caracteres que quebrariam o XML', () => {
  assert.equal(
    escapeXml(`a < b & "c" 'd'`),
    'a &lt; b &amp; &quot;c&quot; &apos;d&apos;',
  );
});

test('compareIdsDesc usa BigInt (IDs maiores que 2^53 nao colapsam)', () => {
  const a = '1799000000000000001';
  const b = '1799000000000000002';
  assert.equal(Number(a) === Number(b), true); // Number perderia a diferenca
  assert.ok(compareIdsDesc(b, a) < 0); // b e mais novo -> vem primeiro
});

test('mergeItems deduplica, ordena do mais novo e respeita o limite', () => {
  const merged = mergeItems(
    [{ id: '10' }, { id: '30' }],
    [{ id: '20' }, { id: '30', text: 'editado' }],
    2,
  );
  assert.deepEqual(merged.map((i) => i.id), ['30', '20']);
  assert.equal(merged[0].text, 'editado');
});

test('normalizeTweet expande RT e mapeia quote/midia', () => {
  const includes = {
    tweets: [
      { id: '100', text: 'post original completo', author_id: '7', created_at: '2026-01-01T00:00:00Z' },
      { id: '101', text: 'citacao', author_id: '8', created_at: '2026-01-02T00:00:00Z' },
    ],
    media: [{ media_key: 'mk1', type: 'photo', url: 'https://pbs.twimg.com/media/foto.jpg' }],
    users: [
      { id: '7', username: 'outra', name: 'Outra' },
      { id: '8', username: 'citado', name: 'Citado' },
      { id: '4242', username: 'voce', name: 'Você' },
    ],
  };
  const rt = normalizeTweet(
    {
      id: '200',
      text: 'RT @outra: post original completo https://t.co/x',
      author_id: '4242',
      created_at: '2026-01-03T00:00:00Z',
      referenced_tweets: [{ type: 'retweeted', id: '100' }],
      attachments: { media_keys: ['mk1'] },
    },
    includes,
    'voce',
  );
  assert.equal(rt.text, 'post original completo');
  assert.equal(rt.retweetOf.authorUsername, 'outra');

  const quote = normalizeTweet(
    {
      id: '201',
      text: 'olha isso',
      author_id: '4242',
      referenced_tweets: [{ type: 'quoted', id: '101' }],
    },
    includes,
    'voce',
  );
  assert.equal(quote.quoted.authorUsername, 'citado');
});

test('buildRssXml gera RSS valido com guid estavel, so descricao+link (sem midia)', () => {
  const config = getConfig({ ...baseEnv });
  const item = normalizeTweet(
    {
      id: '300',
      text: 'oi <mundo> & tchau https://t.co/abc https://t.co/foto',
      author_id: '4242',
      created_at: '2026-02-01T12:00:00Z',
      entities: {
        urls: [
          { url: 'https://t.co/abc', display_url: 'example.com/artigo', expanded_url: 'https://example.com/artigo?a=1&b=2' },
        ],
        media: [{ url: 'https://t.co/foto', type: 'photo' }],
      },
      attachments: { media_keys: ['mk1'] },
    },
    {
      tweets: [],
      media: [{ media_key: 'mk1', type: 'photo', url: 'https://pbs.twimg.com/media/f1.jpg' }],
      users: [{ id: '4242', username: 'voce', name: 'Você' }],
    },
    'voce',
  );

  const xml = buildRssXml({
    items: [item],
    config,
    feedUrl: 'https://exemplo.test/rss.xml',
    author: { username: 'voce', name: 'Você', description: null },
  });

  assert.match(xml, /^<\?xml version="1\.0" encoding="UTF-8"\?>/);
  assert.match(xml, /<rss version="2\.0"/);
  assert.match(xml, /<guid isPermaLink="true">https:\/\/x\.com\/voce\/status\/300<\/guid>/);
  assert.match(xml, /<pubDate>Sun, 01 Feb 2026 12:00:00 GMT<\/pubDate>/);
  // texto escapado, nunca cru
  assert.doesNotMatch(xml, /oi <mundo>/);
  assert.match(xml, /oi &lt;mundo&gt; &amp; tchau/);
  // Descricao em texto puro: nenhuma tag HTML gerada (<p>, <a>, <br>);
  // o t.co vira a URL real como texto simples (escapada no XML)
  assert.match(xml, /oi &lt;mundo&gt; &amp; tchau https:\/\/example\.com\/artigo\?a=1&amp;b=2/);
  assert.doesNotMatch(xml, /&lt;p&gt;|&lt;a\s|&lt;br|&lt;img/);
  assert.doesNotMatch(xml, /t\.co\//);
  // t.co da foto some do texto; midia NAO vai pro feed (so descricao+link)
  assert.doesNotMatch(xml, /t\.co\/foto/);
  assert.doesNotMatch(xml, /<img/);
  assert.doesNotMatch(xml, /<enclosure/);
  assert.doesNotMatch(xml, /<media:content/);
  assert.doesNotMatch(xml, /pbs\.twimg\.com/);
});

function fakePost(id, text, extra = {}) {
  return {
    id: String(id),
    text,
    author_id: '4242',
    created_at: '2026-02-01T12:00:00Z',
    ...extra,
  };
}

// Stub HTTP da X API: prova que (a) a 1a busca usa max_results configurado,
// (b) as seguintes usam since_id e nao reconstroem custo, (c) um 429/erro
// mantem o cache antigo servivel.
function startStubXApi(posts) {
  const calls = [];
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    calls.push({ path: url.pathname, params: Object.fromEntries(url.searchParams) });
    res.setHeader('Content-Type', 'application/json');

    if (url.pathname === '/2/users/by/username/voce') {
      return res.end(JSON.stringify({ data: { id: '4242', username: 'voce', name: 'Você' } }));
    }

    if (url.pathname === '/2/users/4242/tweets') {
      if (process.env.STUB_FAIL === '1') {
        res.statusCode = 429;
        res.setHeader('x-rate-limit-reset', String(Math.floor(Date.now() / 1000) + 900));
        return res.end(JSON.stringify({ detail: 'Too Many Requests' }));
      }
      const sinceId = url.searchParams.get('since_id');
      const max = Number(url.searchParams.get('max_results') || 20);
      let list = [...posts].sort((a, b) => compareIdsDesc(a.id, b.id));
      if (sinceId) list = list.filter((p) => BigInt(p.id) > BigInt(sinceId));
      return res.end(
        JSON.stringify({
          data: list.slice(0, max),
          includes: { tweets: [], media: [], users: [{ id: '4242', username: 'voce', name: 'Você' }] },
          meta: { result_count: Math.min(list.length, max) },
        }),
      );
    }

    res.statusCode = 404;
    return res.end(JSON.stringify({ detail: 'not found' }));
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, calls, base: `http://127.0.0.1:${server.address().port}/2` });
    });
  });
}

test('refreshFeed: 1a vez busca o lote inicial; depois so o que e novo (since_id)', async (t) => {
  const posts = [fakePost('1003', 'terceiro'), fakePost('1001', 'primeiro'), fakePost('1002', 'segundo')];
  const { server, calls, base } = await startStubXApi(posts);
  t.after(() => server.close());

  const config = getConfig({
    ...baseEnv,
    X_USER_ID: '', // forca o lookup username -> ID para testar o cache dele
    X_API_BASE_URL: base,
    INITIAL_MAX_RESULTS: '20',
    FEED_SOURCES: 'official', // este teste exercita so a fonte oficial (stub HTTP)
  });
  const store = new MemoryStore();

  const first = await refreshFeed({ config, store, force: true });
  assert.equal(first.refreshed, true, first.error?.message || first.reason);
  assert.equal(first.state.items.length, 3);
  assert.equal(first.state.sinceId, '1003');
  assert.equal(first.state.userId, '4242');

  const lookupCalls = calls.filter((c) => c.path.includes('/by/username/'));
  const tweetCalls1 = calls.filter((c) => c.path.endsWith('/tweets'));
  assert.equal(lookupCalls.length, 1);
  assert.equal(tweetCalls1[0].params.max_results, '20');
  assert.equal(tweetCalls1[0].params.since_id, undefined);

  // Publica um post novo "no X" e roda de novo forcado
  posts.push(fakePost('1004', 'quarto'));
  const second = await refreshFeed({ config, store, force: true });
  assert.equal(second.state.items.length, 4);
  assert.equal(second.state.sinceId, '1004');

  const tweetCalls = calls.filter((c) => c.path.endsWith('/tweets'));
  assert.equal(tweetCalls.at(-1).params.since_id, '1003'); // so posts > 1003
  assert.equal(calls.filter((c) => c.path.includes('/by/username/')).length, 1); // userId cacheado

  // Sem nada novo: nenhuma leitura retornada, cache intacto
  const third = await refreshFeed({ config, store, force: true });
  assert.equal(third.returnedCount, 0);
  assert.equal(third.state.items.length, 4);

  // Sem force e dentro do intervalo: nem chama a API
  const callsBefore = calls.length;
  const cached = await refreshFeed({ config, store });
  assert.equal(cached.reason, 'fresh');
  assert.equal(calls.length, callsBefore);
});

test('refreshFeed: erro da API (429) preserva o cache antigo', async (t) => {
  const posts = [fakePost('2001', 'unico')];
  const { server, base } = await startStubXApi(posts);
  t.after(() => server.close());

  const config = getConfig({ ...baseEnv, X_API_BASE_URL: base, FEED_SOURCES: 'official' });
  const store = new MemoryStore();

  const ok = await refreshFeed({ config, store, force: true });
  assert.equal(ok.state.items.length, 1);

  process.env.STUB_FAIL = '1';
  t.after(() => delete process.env.STUB_FAIL);
  const failed = await refreshFeed({ config, store, force: true });
  assert.equal(failed.reason, 'error');
  assert.equal(failed.error.status, 429);
  assert.equal(failed.state.items.length, 1); // stale, mas servivel
  assert.equal(failed.state.items[0].text, 'unico');
  assert.ok(failed.state.lastError);
});

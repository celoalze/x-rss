import assert from 'node:assert/strict';
import { test } from 'node:test';

import { getConfig } from '../lib/config.mjs';
import { refreshFeed } from '../lib/feed.mjs';
import { mergeItems } from '../lib/feed.mjs';
import { parseJinaProfile } from '../lib/sources/jina.mjs';
import { legacyTweetToItem } from '../lib/sources/legacy.mjs';
import { parseRssItems } from '../lib/sources/rssfeed.mjs';
import { parseProfileSsr } from '../lib/sources/ssr.mjs';
import { parseSyndicationTimeline } from '../lib/sources/syndication.mjs';
import { MemoryStore } from '../lib/store.mjs';

const slim = (over = {}) => ({
  id: '1',
  text: 'texto',
  createdAt: '2026-02-01T12:00:00Z',
  lang: null,
  authorUsername: 'voce',
  authorName: 'Você',
  media: [],
  metrics: null,
  urls: [],
  hashtags: [],
  mediaShortUrls: [],
  inReplyToId: null,
  retweetOf: null,
  quoted: null,
  repliedTo: null,
  ...over,
});

test('SSR: extrai tweets do payload escapado da pagina de perfil', () => {
  const html = [
    '\\"tweet_results\\":{\\"id\\":\\"VEh\\",\\"rest_id\\":\\"2131948477873635357\\",\\"result\\":{\\"__isTweetResult\\":\\"Tweet\\",\\"core\\":{\\"user_results\\":{\\"result\\":{\\"core\\":{\\"name\\":\\"Celo Alze\\",\\"screen_name\\":\\"CeloAlze\\"}}}},\\"counts\\":{\\"bookmark_count\\":1,\\"favorite_count\\":42,\\"quote_count\\":3,\\"reply_count\\":2,\\"retweet_count\\":5},\\"details\\":{\\"created_at_ms\\":1797131101000,\\"full_text\\":\\"oi <mundo> & #roblox https://t.co/abc https://t.co/foto\\",\\"hashtag_entities\\":[{\\"text\\":\\"roblox\\"}],\\"smarttags\\":[]},\\"legacy\\":{\\"entities\\":{\\"media\\":[{\\"expanded_url\\":\\"https://x.com/CeloAlze/status/2131948477873635357/photo/1\\"}]},\\"lang\\":\\"pt\\"},\\"media_entities2\\":[{\\"expanded_url\\":\\"https://x.com/CeloAlze/status/2131948477873635357/photo/1\\",\\"id_str\\":\\"99\\",\\"indices\\":[38,55],\\"media_url_https\\":\\"https://pbs.twimg.com/media/foto.jpg\\",\\"original_info\\":{\\"height\\":480,\\"width\\":640},\\"type\\":\\"photo\\"}],\\"mention_entities\\":[],\\"rest_id\\":\\"2131948477873635357\\",\\"url_entities\\":[{\\"display_url\\":\\"example.com\\",\\"expanded_url\\":\\"https://example.com/a?x=1&y=2\\",\\"url\\":\\"https://t.co/abc\\",\\"indices\\":[21,37]}],\\"views\\":{\\"count\\":\\"10\\"}}}',
    '\\"tweet_results\\":{\\"id\\":\\"VEh\\",\\"rest_id\\":\\"2131888588442800336\\",\\"result\\":{\\"__isTweetResult\\":\\"Tweet\\",\\"core\\":{\\"user_results\\":{\\"result\\":{\\"core\\":{\\"name\\":\\"Celo Alze\\",\\"screen_name\\":\\"CeloAlze\\"}}}},\\"counts\\":{\\"bookmark_count\\":0,\\"favorite_count\\":1,\\"quote_count\\":0,\\"reply_count\\":0,\\"retweet_count\\":0},\\"details\\":{\\"created_at_ms\\":1797131200000,\\"full_text\\":\\"video novo\\",\\"hashtag_entities\\":[],\\"smarttags\\":[]},\\"legacy\\":{\\"entities\\":{\\"media\\":[]},\\"lang\\":\\"en\\"},\\"media_entities2\\":[{\\"expanded_url\\":\\"https://x.com/CeloAlze/status/2131888588442800336/video/1\\",\\"id_str\\":\\"98\\",\\"indices\\":[11,28],\\"media_url_https\\":\\"https://pbs.twimg.com/ext_tw_video_thumb/98/pu/img/thumb.jpg\\",\\"original_info\\":{\\"height\\":720,\\"width\\":978},\\"type\\":\\"video\\"}],\\"rest_id\\":\\"2131888588442800336\\",\\"url_entities\\":[],\\"views\\":{\\"count\\":\\"9\\"}}}',
  ].join('xxxx');

  const items = parseProfileSsr(html, 'CeloAlze');
  assert.equal(items.length, 2);

  const [first] = items;
  assert.equal(first.id, '2131948477873635357');
  assert.equal(first.text, 'oi <mundo> & #roblox https://t.co/abc https://t.co/foto');
  assert.equal(first.authorUsername, 'CeloAlze');
  assert.equal(first.createdAt, new Date(1797131101000).toISOString());
  assert.equal(first.metrics.likes, 42);
  assert.equal(first.metrics.retweets, 5);
  assert.equal(first.hashtags[0], 'roblox');
  assert.equal(first.urls[0].expandedUrl, 'https://example.com/a?x=1&y=2');
  assert.equal(first.media[0].type, 'photo');
  assert.equal(first.media[0].url, 'https://pbs.twimg.com/media/foto.jpg');
  assert.equal(first.media[0].width, 640);
  assert.deepEqual(first.mediaShortUrls, ['https://t.co/foto']);

  const second = items[1];
  assert.equal(second.media[0].type, 'video');
  assert.equal(second.media[0].url, null);
  assert.equal(second.media[0].previewUrl, 'https://pbs.twimg.com/ext_tw_video_thumb/98/pu/img/thumb.jpg');
});

test('RSS/Nitter: parseia item com CDATA, html na descricao e foto embutida', () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel><title>@CeloAlze</title>
<item>
<title>post &lt;com&gt; entidades</title>
<link>https://x.com/CeloAlze/status/2132000000000000001</link>
<guid>https://x.com/CeloAlze/status/2132000000000000001</guid>
<pubDate>Sun, 13 Dec 2026 03:00:00 GMT</pubDate>
<description><![CDATA[<p>texto <a href="https://example.com">com link</a> &amp; foto</p><p><img src="https://pbs.twimg.com/media/a.jpg" /></p>]]></description>
</item>
<item><title>sem id valido</title><link>https://example.com/outra</link></item>
</channel></rss>`;

  const items = parseRssItems(xml, 'CeloAlze');
  assert.equal(items.length, 1);
  assert.equal(items[0].id, '2132000000000000001');
  assert.equal(items[0].authorUsername, 'CeloAlze');
  assert.match(items[0].text, /texto com link & foto/);
  assert.equal(items[0].media[0].url, 'https://pbs.twimg.com/media/a.jpg');
  assert.equal(items[0].createdAt, '2026-12-13T03:00:00.000Z');
});

test('Legacy (guest): RT usa texto/midia do original e mapeia entidades', () => {
  const item = legacyTweetToItem(
    {
      id_str: '500',
      full_text: 'RT @outra: original completo',
      created_at: 'Sun Dec 13 03:00:00 +0000 2026',
      favorite_count: 3,
      retweet_count: 9,
      reply_count: 1,
      user: { screen_name: 'voce', name: 'Você' },
      entities: {
        urls: [{ url: 'https://t.co/a', display_url: 'example.com', expanded_url: 'https://example.com' }],
        hashtags: [],
        media: [{ type: 'photo', media_url_https: 'https://pbs.twimg.com/media/x.jpg', url: 'https://t.co/foto' }],
      },
      retweeted_status: {
        id_str: '499',
        full_text: 'original completo #roblox',
        favorite_count: 99,
        user: { screen_name: 'outra', name: 'Outra' },
        entities: { media: [{ type: 'photo', media_url_https: 'https://pbs.twimg.com/media/orig.jpg' }] },
      },
    },
    'voce',
  );
  assert.equal(item.text, 'original completo #roblox');
  assert.equal(item.retweetOf.authorUsername, 'outra');
  assert.equal(item.media[0].url, 'https://pbs.twimg.com/media/orig.jpg');
  assert.equal(item.hashtags.length, 0); // hashtags do wrapper, nao do original
  assert.equal(item.createdAt, '2026-12-13T03:00:00.000Z');
});

test('Syndication: encontra tweet_results aninhados nas instructions', () => {
  const payload = {
    timeline: { instructions: [{ entries: [{ content: { itemContent: { tweet_results: { result: {
      __typename: 'Tweet',
      rest_id: '2132100000000000002',
      core: { user_results: { result: { core: { name: 'Celo Alze', screen_name: 'CeloAlze' } } } },
      counts: { favorite_count: 7, retweet_count: 1, reply_count: 0 },
      details: { created_at_ms: 1797131101000, full_text: 'via syndication', hashtag_entities: [{ text: 'x' }], url_entities: [] },
      legacy: { entities: { media: [] }, lang: 'pt' },
    } } } } }] }] },
  };
  const items = parseSyndicationTimeline(payload, 'CeloAlze');
  assert.equal(items.length, 1);
  assert.equal(items[0].id, '2132100000000000002');
  assert.equal(items[0].text, 'via syndication');
  assert.equal(items[0].authorUsername, 'CeloAlze');
  assert.equal(items[0].metrics.likes, 7);
});

test('Jina: parseia bullets do markdown, ID sintetico estavel, sem data', () => {
  const md = `# Celo Alze (@CeloAlze) on X

Brazil

## Celo Alze's posts

*   primeiro post via jina  
*   segundo com video [Video 6](blob:https://x.com/abc)![Image 3: Video thumbnail](https://pbs.twimg.com/ext_tw_video_thumb/1/pu/img/t.jpg)    
`;
  const items = parseJinaProfile(md, 'CeloAlze');
  assert.equal(items.length, 2);
  assert.match(items[0].id, /^\d+$/);
  assert.equal(items[0].createdAt, null);
  assert.equal(items[1].media[0].previewUrl, 'https://pbs.twimg.com/ext_tw_video_thumb/1/pu/img/t.jpg');
  assert.doesNotMatch(items[1].text, /blob:/);
  // estavel: mesmo texto -> mesmo id
  assert.equal(parseJinaProfile(md, 'CeloAlze')[0].id, items[0].id);
});

test('Jina variante suja: links [](status/ID) viram ID real e texto limpo', () => {
  const md = `## Celo Alze's posts

*   [](https://x.com/CeloAlze/status/2132372558393581702) [](https://x.com/CeloAlze/status/2132372558393581702) Roblox is introducing pre-roll ads before games load. [Video 9](blob:https://x.com/xyz)![Image 5: Video thumbnail](https://pbs.twimg.com/ext_tw_video_thumb/1/pu/img/t.jpg)
`;
  const items = parseJinaProfile(md, 'CeloAlze');
  assert.equal(items.length, 1);
  assert.equal(items[0].id, '2132372558393581702');
  assert.equal(items[0].syntheticId, false);
  assert.equal(items[0].text, 'Roblox is introducing pre-roll ads before games load.');

  // E o merge repara um item sintetico ja gravado com esse formato sujo
  const junk = slim({
    id: '1132242011723903793',
    syntheticId: true,
    text: '[](https://x.com/CeloAlze/status/2132372558393581702) Celo Alze@CeloAlze 56m Roblox is introducing pre-roll ads before games load.',
    createdAt: '2026-12-14T08:06:58.000Z',
  });
  const real = slim({
    id: '2132372558393581702',
    text: 'Roblox is introducing pre-roll ads before games load. https://t.co/xyz',
    createdAt: '2026-12-14T00:00:00.000Z',
    metrics: { likes: 5, retweets: 1, replies: 0 },
  });
  const merged = mergeItems([junk], [real], 100);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].id, '2132372558393581702');
  assert.equal(merged[0].text, 'Roblox is introducing pre-roll ads before games load. https://t.co/xyz');
});

test('mergeItems preserva createdAt existente quando a fonte nao traz data', () => {
  const merged = mergeItems(
    [slim({ id: '7', createdAt: '2026-01-01T00:00:00.000Z' })],
    [slim({ id: '7', createdAt: null, text: 'mesmo post' })],
    100,
  );
  assert.equal(merged[0].createdAt, '2026-01-01T00:00:00.000Z');
});

test('mergeItems deduplica mesmo post entre fontes (ID real x sintetico)', () => {
  // Cache passou pela Jina primeiro: item sintetico, sem metricas, texto sem t.co
  const jinaItem = slim({
    id: '9172635481029384756',
    syntheticId: true,
    text: 'Roblox testing coisa nova',
    createdAt: null,
    metrics: null,
  });
  // Depois o SSR traz o mesmo post: ID real, metricas e texto com t.co no fim
  const ssrItem = slim({
    id: '2131948477873635357',
    text: 'Roblox testing coisa nova https://t.co/abc123',
    createdAt: '2026-12-13T03:05:01.000Z',
    metrics: { likes: 10, retweets: 2, replies: 1 },
  });
  const merged = mergeItems([jinaItem], [ssrItem], 100);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].id, '2131948477873635357'); // o rico vence

  // E o inverso nao rebaixa: sintetico novo nao substitui o real do cache
  const merged2 = mergeItems([ssrItem], [{ ...jinaItem, text: 'Roblox testing coisa nova https://t.co/abc123' }], 100);
  assert.equal(merged2.length, 1);
  assert.equal(merged2[0].id, '2131948477873635357');
});

test('refreshFeed: cascata — primeira fonte falha, segunda assume; falha total mantem cache', async () => {
  const config = getConfig({ X_USERNAME: 'voce', FEED_SOURCES: 'ssr,nitter' });
  const store = new MemoryStore();

  const chain = [
    { name: 'ssr', fetch: async () => { throw new Error('bloqueio anti-bot'); } },
    { name: 'rss:instancia', fetch: async () => [slim({ id: '4002', text: 'via rss' })] },
  ];
  const result = await refreshFeed({ config, store, force: true, fetchers: chain });
  assert.equal(result.source, 'rss:instancia');
  assert.equal(result.state.items.length, 1);
  assert.equal(result.state.sourceErrors.ssr, 'bloqueio anti-bot');
  assert.equal(result.state.source, 'rss:instancia');

  const failing = [
    { name: 'ssr', fetch: async () => { throw new Error('fora do ar'); } },
    { name: 'rss:x', fetch: async () => { throw new Error('timeout'); } },
  ];
  const stale = await refreshFeed({ config, store, force: true, fetchers: failing });
  assert.equal(stale.reason, 'error');
  assert.equal(stale.state.items.length, 1); // cache preservado
  assert.equal(stale.state.items[0].text, 'via rss');
});

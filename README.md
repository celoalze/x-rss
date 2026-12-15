# x-rss — your X/Twitter posts as RSS, no paid API required

Generates an `rss.xml` feed of your account's posts using **free sources** (no paid token): the public profile page, RSS from Nitter instances, the guest flow of the web API, official embeds syndication, and a reader proxy. The official X API v2 remains available as a last-resort source **if** you ever have credits on it (today it is pay-per-read, and a legacy Free app returns `403 client-not-enrolled`).

Hosting: **GitHub** (Actions every 15/30/60 min + Pages, recommended) or **Vercel** (serverless functions). Same code in both modes.

> ⚠️ Honest warning: unofficial sources are fragile by nature — X changes layouts, adds anti-bot walls, rotates endpoints. The design mitigates this with a **source chain + cache**: if one source dies, the next takes over; if all of them die, the feed keeps serving already-known posts. Scraping may also violate X's Terms — personal use, at your own risk.

---

## How it works

```
                  every 15/30/60 min
 GitHub Actions ───────────────► scripts/refresh.mjs ──► source chain
 (cron)                              │  ssr → nitter/rss → guest → syndication → jina → official?
                                     ▼
                          data/state.json (cache, deduplicated by ID)
                                     ▼
                              rss.xml ──► GitHub Pages ──► your RSS reader

 Vercel:  /rss.xml ─► function that serves from cache and only tries to
                      refresh when the cache is "old" (configurable interval)
```

## The sources (in this order, configurable via `FEED_SOURCES`)

| Source | What it is | Cost |
|---|---|---|
| `ssr` | Public profile page `https://x.com/<user>` (no login) — recent tweets are embedded in the page payload | free |
| `nitter` | RSS from Nitter instances (default list from the project wiki, configurable) — any RSS template with `{username}` works, incl. a self-hosted RSSHub | free |
| `guest` | Unauthenticated guest flow of the web API v1.1 (activate + user_timeline) | free |
| `syndication` | `cdn.syndication.twimg.com/timeline/profile` (official embeds) | free |
| `jina` | Jina Reader (`r.jina.ai`) renders the profile page — works even from datacenter IPs | free |
| `official` | X API v2 with Bearer/Key+Secret — only joined if credentials are configured | **paid per read** |

Observed behavior in tests (Dec 13, 2026): from a residential IP, `ssr` returned the 5 most recent posts; from a GitHub Actions datacenter IP, X blocked `ssr` (403) and most public Nitter instances sit behind anti-bot (Anubis/Cloudflare) — in that environment `jina` took over successfully. That's why the chain tries every source in order and **logs each source's error** (Action log / health endpoint): what works depends on the egress IP. If your own instance works better, just add it to `NITTER_INSTANCES`.

`jina` limitations: its markdown has no post IDs or dates — the ID becomes a stable text hash and the date is the first-seen time (accuracy ≈ polling interval).

### Cache mechanics

- Each source returns at most the most recent ~5–20 posts; the tool **merges and deduplicates** them into `data/state.json` (keeps up to `MAX_STORED_ITEMS`, default 100), so polling every 15/30 min accumulates well beyond any single source's window. The same post arriving from two sources with different IDs is deduplicated by author+text, preferring the richer copy (real ID/metrics over a synthetic hash).
- A cycle with no new posts creates no commit (GitHub mode).
- Total source failure → the feed keeps serving the last cache (stale), never an error to the RSS reader.

### Feed content

Deliberately minimal: **title + link + description only**. The description is the post's **plain text** — sanitized, with no generated HTML tags, images, or video (short links are expanded to their real URLs as plain text; media links are dropped). `guid` is the post URL (stable; readers never duplicate items) and `pubDate` is each post's real date when the source provides one.

---

## Mode A — GitHub (recommended)

1. **Secrets/Variables** under *Settings → Secrets and variables → Actions*:
   - *Variables*: `X_USERNAME` (your handle, without `@`) — the **only required** setting.
   - Optional: `NITTER_INSTANCES`, `FEED_SOURCES`, `INCLUDE_REPLIES`, `INCLUDE_RETWEETS`.
   - Only if you want the paid official source: *Secrets* `X_BEARER_TOKEN` (or `X_API_KEY` + `X_API_SECRET`).
2. **GitHub Pages**: *Settings → Pages → Deploy from a branch → `main` / `/ (root)`*.
3. **Actions → "Atualizar feed do X" → Run workflow** once.
4. Feed URL: `https://YOUR_USER.github.io/YOUR_REPO/rss.xml`

Frequency: edit the cron line in [`.github/workflows/refresh.yml`](.github/workflows/refresh.yml) — `7,22,37,52 * * * *` (15 min), `7,37 * * * *` (default, 30 min), `7 * * * *` (60 min). Scheduled workflows only run on the default branch.

> ⚠️ **GitHub's scheduler is currently unreliable (platform-wide).** Since late Aug 2026, `schedule` events are massively delayed or silently dropped — independent measurements of hundreds of public workflows show ~2 runs/day regardless of the cron expression (ours: 2 runs in 28h with a `*/30` cron, while manual dispatches start in seconds). The workflow itself is fine; the trigger is the problem. For dependable 15/30-min updates, trigger it externally:
>
> 1. At [cron-job.org](https://cron-job.org) (free), create a job every 30 min: `POST https://api.github.com/repos/YOUR_USER/YOUR_REPO/actions/workflows/refresh.yml/dispatches` with headers `Authorization: Bearer <token>`, `Accept: application/vnd.github+json`, `Content-Type: application/json` and body `{"ref":"main"}`.
> 2. The token: GitHub → Settings → Developer settings → Fine-grained tokens, scoped to **this repository only** with **Actions: Read and write**, short expiry. It stays stored at cron-job.org — treat it as a credential (revoke/rotate in GitHub if needed).
>
> Alternative with the same effect: deploy to Vercel (Mode B) and point the external cron at `GET /api/refresh` with the scoped `CRON_SECRET` instead — plus reader-triggered refresh comes for free there.

## Mode B — Vercel

1. Import the repo at [vercel.com](https://vercel.com) → *Add New → Project*.
2. Environment Variables: `X_USERNAME` (plus any optional ones you want).
3. Feed URL: `https://YOUR_PROJECT.vercel.app/rss.xml`

Notes: the cron in `vercel.json` is **daily** because the Hobby plan rejects more frequent schedules (a sub-daily expression fails the deploy). In practice you don't need it: when a reader hits `/rss.xml` and the cache is older than `REFRESH_INTERVAL_MINUTES` (default 30), the function tries to refresh before answering. To push updates even without readers, point a free external scheduler (cron-job.org etc.) at `GET /api/refresh` with `Authorization: Bearer <CRON_SECRET>` every 15/30 min.

Real cache persistence on Vercel needs external storage (the filesystem is ephemeral): create a free **Upstash Redis** database and set `UPSTASH_REDIS_REST_URL`/`UPSTASH_REDIS_REST_TOKEN` — the tool speaks their REST API with zero packages.

### Diagnostics

`GET /api/health` (Vercel) shows configured sources, the last source that succeeded, each source's latest error, cached post count, and last success — without exposing secrets. In GitHub mode, the Action log carries the same per-source detail.

---

## Environment variables

| Variable | Default | Description |
|---|---|---|
| `X_USERNAME` | — | Your account (without `@`). **Required.** |
| `FEED_SOURCES` | `ssr,nitter,guest,syndication,jina` | Source order. `official` auto-joins at the end when credentials exist. |
| `NITTER_INSTANCES` | wiki list | RSS templates with `{username}`, comma-separated. E.g. `https://my-instance/{username}/rss` or `https://my-rsshub/twitter/user/{username}`. |
| `X_GUEST_BEARER` | — | Pinned guest bearer (if automatic extraction from the web client fails). |
| `INCLUDE_REPLIES` | `false` | Include replies in the timeline? |
| `INCLUDE_RETWEETS` | `true` | Include retweets? |
| `X_BEARER_TOKEN` / `X_API_KEY`+`X_API_SECRET` | — | Official-source credentials (paid). |
| `X_USER_ID` | — | Numeric ID (official source only). |
| `INITIAL_MAX_RESULTS` | `20` | **Official** source's first-fetch size. |
| `REFRESH_INTERVAL_MINUTES` | `30` | Vercel: max cache age before retrying sources. |
| `CRON_SECRET` | — | Protects `GET /api/refresh`. |
| `UPSTASH_REDIS_REST_URL` / `_TOKEN` | — | Vercel cache persistence (optional). |

## Testing / running locally

```bash
npm test                      # 15 tests: source parsers (fixtures) + chain + official API (stub HTTP)
cp .env.example .env          # X_USERNAME=your_handle is enough
node scripts/refresh.mjs      # updates rss.xml and data/state.json
```

## Common problems

- **Log says "all sources failed"** → `/api/health` (or the Action log) shows why per source: anti-bot (403/challenge page), changed layout (SSR with no tweets), DNS, etc. Swap/add instances in `NITTER_INSTANCES`; the feed keeps serving cache meanwhile.
- **Feed gains no new posts but the Action passes** → a source answered only with posts older than the cache (short source window + long interval). Shorten the cron interval (15 min) — free sources have no per-read cost.
- **`403 client-not-enrolled` on the `official` source** → the app is stuck on the legacy Free plan (not migrated to pay-per-use). Since `official` is last in the chain this doesn't take the feed down; to actually use it, migrate the app to the Pay-per-use package in the Developer Console and regenerate the Bearer Token.
- **Vercel deploy fails over cron** → sub-daily expression on the Hobby plan. Go back to the daily cron in `vercel.json` and use an external scheduler.

## Security

No token is required for the free sources. If you configure official credentials, put them only in *Secrets* (never commit `.env`). `data/state.json` holds already-public posts plus source/error metadata — it is meant to be committed in GitHub mode.

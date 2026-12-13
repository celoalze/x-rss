# x-rss — seus posts do X/Twitter como RSS, sem pagar pela API

Gera um `rss.xml` dos posts da sua conta usando **fontes gratuitas** (nenhum token pago): a página pública do perfil, RSS de instâncias Nitter/RSSHub, o fluxo guest da API web e o syndication oficial de embeds. A API v2 oficial continua suportada como última fonte, **se** um dia você tiver créditos nela (hoje ela é paga por leitura e nosso app de teste tomou 403 `client-not-enrolled` no plano Free legado).

Hospedagem: **GitHub** (Actions a cada 15/30/60 min + Pages, recomendado) ou **Vercel** (funções serverless). O código é o mesmo nos dois modos.

> ⚠️ Aviso honesto: fontes não-oficiais são frágeis por natureza — o X muda layout, coloca anti-bot, rotaciona endpoints. O desenho mitiga isso com **cadeia de fontes + cache**: se uma fonte cai, a próxima assume; se todas caem, o feed continua servindo os posts já conhecidos. Também pode violar os Termos do X para scraping — uso pessoal, por sua conta e risco.

---

## Como funciona

```
                 a cada 15/30/60 min
 GitHub Actions ───────────────► scripts/refresh.mjs ──► cadeia de fontes
 (cron)                              │  ssr → nitter/rss → guest → syndication → official?
                                     ▼
                          data/state.json (cache, deduplicado por ID)
                                     ▼
                              rss.xml ──► GitHub Pages ──► seu leitor de RSS

 Vercel:  /rss.xml ─► função que serve do cache e só tenta atualizar
                     se o cache estiver "velho" (intervalo configurável)
```

## As fontes (nessa ordem, configurável via `FEED_SOURCES`)

| Fonte | O que é | Custo |
|---|---|---|
| `ssr` | HTML público `https://x.com/<user>` (sem login) — os tweets recentes vêm embutidos no payload da página | grátis |
| `nitter` | RSS de instâncias do Nitter (lista padrão da wiki do projeto, configurável) — qualquer template RSS com `{username}` serve, incl. RSSHub próprio | grátis |
| `guest` | Fluxo guest não-autenticado da API web v1.1 (activate + user_timeline) | grátis |
| `syndication` | `cdn.syndication.twimg.com/timeline/profile` (embeds oficiais) | grátis |
| `jina` | Leitor Jina (`r.jina.ai`) renderiza a página do perfil — funciona mesmo de IP de datacenter | grátis |
| `official` | X API v2 com Bearer/Key+Secret — só entra se houver credencial configurada | **pago por leitura** |

Estado observado em testes (13/dez/2026): do IP residencial, o `ssr` respondeu com os 5 posts mais recentes; do IP de datacenter do GitHub Actions, o X bloqueou o `ssr` (403) e várias instâncias do Nitter estão atrás de anti-bot (Anubis/Cloudflare) — nesse ambiente quem assumiu foi o `jina`. Por isso a cadeia tenta todas em ordem e **registra o erro de cada fonte** no log/health: o que funciona varia por IP de saída. Limitação do `jina`: o markdown não traz IDs nem datas — o ID vira um hash estável do texto e a data é a da primeira coleta (precisão ~ intervalo do polling). Se uma instância sua funcionar melhor, basta colocá-la em `NITTER_INSTANCES`.

### Mecânica do cache

- Cada fonte devolve no máximo ~5–20 posts recentes; a ferramenta **funde e deduplica por ID** no `data/state.json` (guarda até `MAX_STORED_ITEMS`, padrão 100). Rodar de 15/30 em 30 min acumula a timeline muito além da janela de cada fonte.
- Ciclo sem post novo não gera commit (modo GitHub).
- Falha total das fontes → feed continua servindo o último cache (stale), nunca um erro para o leitor de RSS.

---

## Modo A — GitHub (recomendado)

1. **Secrets/Variables** em *Settings → Secrets and variables → Actions*:
   - *Variables*: `X_USERNAME` (seu @, sem o `@`) — **único item obrigatório**.
   - Opcionais: `NITTER_INSTANCES`, `FEED_SOURCES`, `INCLUDE_REPLIES`, `INCLUDE_RETWEETS`.
   - Só se quiser a fonte oficial paga: *Secrets* `X_BEARER_TOKEN` (ou `X_API_KEY`+`X_API_SECRET`).
2. **GitHub Pages**: *Settings → Pages → Deploy from a branch → `main` / `/ (root)`*.
3. **Actions → "Atualizar feed do X" → Run workflow** uma vez.
4. Feed em: `https://SEU_USUARIO.github.io/SEU_REPO/rss.xml`

Frequência: edite o cron em [`.github/workflows/refresh.yml`](.github/workflows/refresh.yml) — `*/15 * * * *` (15 min), `*/30 * * * *` (padrão), `0 * * * *` (60 min). O GitHub pode atrasar alguns minutos; o agendamento só roda na branch padrão.

## Modo B — Vercel

1. Importe o repo em [vercel.com](https://vercel.com) → *Add New → Project*.
2. Environment Variables: `X_USERNAME` (e as opcionais que quiser).
3. Feed em: `https://SEU_PROJETO.vercel.app/rss.xml`

Notas: o cron do `vercel.json` é **diário** porque o plano Hobby rejeita intervalos menores (mais frequente derruba o deploy). Na prática nem precisa: se um leitor consultar `/rss.xml` com o cache mais velho que `REFRESH_INTERVAL_MINUTES` (padrão 30), a função tenta atualizar antes de responder. Para empurrar a atualização mesmo sem leitores, aponte um agendador externo gratuito (cron-job.org etc.) para `GET /api/refresh` com `Authorization: Bearer <CRON_SECRET>` a cada 15/30 min.

Persistência real do cache na Vercel pede um armazenamento externo (filesystem é efêmero): crie um Redis **Upstash gratuito** e preencha `UPSTASH_REDIS_REST_URL`/`UPSTASH_REDIS_REST_TOKEN` — a ferramenta fala o REST deles sem nenhum pacote.

### Diagnóstico

`GET /api/health` (Vercel) mostra fontes configuradas, última fonte que funcionou, erro de cada fonte, nº de posts em cache e último sucesso — sem expor segredos. No GitHub, o log da Action traz a mesma informação por fonte.

---

## Variáveis de ambiente

| Variável | Padrão | Descrição |
|---|---|---|
| `X_USERNAME` | — | Sua conta (sem `@`). **Obrigatório.** |
| `FEED_SOURCES` | `ssr,nitter,guest,syndication,jina` | Ordem das fontes. `official` entra sozinha no fim se houver credencial. |
| `NITTER_INSTANCES` | lista da wiki | Templates RSS com `{username}`, separados por vírgula. Ex.: `https://instancia/{username}/rss` ou `https://meu-rsshub/twitter/user/{username}`. |
| `X_GUEST_BEARER` | — | Bearer guest fixo (se a extração automática do web client falhar). |
| `INCLUDE_REPLIES` | `false` | Incluir respostas na timeline? |
| `INCLUDE_RETWEETS` | `true` | Incluir RTs? |
| `X_BEARER_TOKEN` / `X_API_KEY`+`X_API_SECRET` | — | Credenciais da fonte oficial (paga). |
| `X_USER_ID` | — | ID numérico (só interessa à fonte oficial). |
| `INITIAL_MAX_RESULTS` | `20` | Posts da primeira coleta **oficial** (primeiras coletas das outras fontes já vêm completas conforme a fonte). |
| `REFRESH_INTERVAL_MINUTES` | `30` | Vercel: idade máxima do cache antes de retentar as fontes. |
| `CRON_SECRET` | — | Protege `GET /api/refresh`. |
| `UPSTASH_REDIS_REST_URL` / `_TOKEN` | — | Persistência do cache na Vercel (opcional). |

## O que tem no feed

Título = primeira linha do post; corpo HTML com links reais expandidos, `@`/`#` clicáveis, fotos embutidas, vídeo com link "assistir no X", bloco de quote/resposta quando a fonte fornece, contadores quando disponíveis. `guid` = URL do post (estável, leitores não duplicam) e `pubDate` real de cada post.

## Testando / rodando local

```bash
npm test                      # 12 testes: parsers das fontes (fixtures) + cascata + API oficial (stub)
cp .env.example .env          # X_USERNAME=seu_usuario basta
node scripts/refresh.mjs      # atualiza rss.xml e data/state.json
```

## Problemas comuns

- **Log diz "todas as fontes falharam"** → o `/api/health` (ou o log da Action) mostra o motivo de cada uma: anti-bot (`403`, página de desafio), layout mudado (SSR sem tweets), DNS, etc. Troque/adicione instâncias em `NITTER_INSTANCES`; o feed segue servindo o cache enquanto isso.
- **Feed não ganha post novo, mas a Action passa** → alguma fonte respondeu com posts mais antigos que os do cache (janela curta da fonte + intervalo longo). Diminua o intervalo do cron (15 min) — as fontes gratuitas não têm custo por leitura.
- **Posts aparecendo duplicados no leitor** → não deveria: guid é a URL do post. Se importar o mesmo feed em dois leitores, cada um trata separado.
- **403 `client-not-enrolled` no log da fonte official** → app preso no plano Free legado (não migrado para pay-per-use). Como a oficial é só a última da cadeia, isso não derruba o feed; para usar a oficial de verdade é preciso migrar o app para o pacote Pay-per-use no console e regenerar o Bearer.
- **Vercel: deploy falha falando de cron** → expressão mais frequente que 1×/dia no plano Hobby. Volte à diária do `vercel.json` e use agendador externo.

## Segurança

Token nenhum é necessário nas fontes gratuitas. Se cadastrar credenciais oficiais, só em *Secrets* (nunca commitar `.env`). `data/state.json` contém posts já públicos + metadados de fonte/erro — é para ser commitado mesmo no modo GitHub.

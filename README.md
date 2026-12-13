# x-rss — seus posts do X/Twitter como RSS

Uma ferramentinha zero-dependências que consulta **a API oficial do X** em intervalos regulares (15/30/60 min), guarda os posts num cache e publica um `rss.xml` válido para qualquer leitor (Feedly, Inoreader, NetNewsWire, FreshRSS, Miniflux…).

Pode ser hospedada **no GitHub** (Actions + Pages, caminho recomendado) ou **na Vercel** (funções serverless). Os dois modos usam exatamente o mesmo código de coleta.

---

## ⚠️ E o plano gratuito da API? Vai servir?

Resposta honesta, com o estado das coisas em 2026:

- O **plano gratuito legado acabou**: ele tinha só **100 leituras/mês** (era um plano de escrita/teste, praticamente inútil para ler timeline). Em **fevereiro/2026** o X migrou todo mundo para **pay-per-use**: você compra créditos e paga por recurso lido — **US$ 0,005 por post lido** e **US$ 0,010 por perfil lido** (leitura dos *seus próprios* posts pode sair a US$ 0,001 — "Owned Reads"). Preços mudam; confira no [Developer Console](https://console.x.com). Quem estava no gratuito legado recebeu um voucher único de US$ 10.
- **Por que esta ferramenta foi desenhada para caber no bolso:**
  - Ela **não busca a timeline inteira a cada ciclo**. Guarda um `since_id` e pede só posts *mais novos* que o último visto. Post novo = leitura cobrada; ciclo sem post novo = **zero leituras**.
  - O lookup `username → ID` é feito **uma vez** e cacheado (ou nem isso, se você informar `X_USER_ID`).
  - Leitor de RSS **nunca** dispara chamada à API ao ler o feed: no modo GitHub ele lê um arquivo estático; na Vercel há cache + trava de intervalo (`REFRESH_INTERVAL_MINUTES`).
  - A deduplicação diária do X (mesmo post lido duas vezes no mesmo dia UTC conta uma vez) é um bônus que esta arquitetura explora sem depender dela.
- **Estimativa prática** (pay-per-use, ~3 posts/dia seus): só os posts novos contam → ~90 leituras/mês → **≈ US$ 0,09–0,45/mês**. A busca inicial é a maior despesa única: com `INITIAL_MAX_RESULTS=20` são 20 leituras *uma vez*.
- Se a sua conta ainda estiver num limite legado minúsculo, comece com `INITIAL_MAX_RESULTS=10`, intervalo de 60 min, e monitore o consumo no console. Se os créditos acabarem, **o feed não quebra**: ele continua servindo o último cache (ver resiliência abaixo) e volta a atualizar quando você recarregar.
- Configure um **limite de gastos** no Developer Console para nunca ter surpresa na fatura.

## Como funciona

```
                 a cada 15/30/60 min
 GitHub Actions ───────────────► scripts/refresh.mjs ──► API oficial do X
 (cron)                              │  since_id: só posts novos
                                     ▼
                          data/state.json (cache + since_id)
                                     ▼
                              rss.xml ──► GitHub Pages ──► seu leitor de RSS

 Vercel:  /rss.xml ─► função que serve do cache e só chama a API
                     se o cache estiver "velho" (intervalo configurável)
```

## Resiliência ("não quebrar facilmente")

| Problema | O que acontece |
|---|---|
| API retorna 429 (rate limit) | Não insistimos. O erro é registrado e o feed continua servindo o cache. |
| API retorna 5xx / timeout / rede caiu | Retry curto com backoff (3 tentativas) e, falhando, serve o cache velho. |
| Créditos/cota esgotados (403) | O feed **continua no ar** com os últimos posts; volta a atualizar sozinho quando houver crédito. |
| Post com `<`, `&`, aspas, emoji | Tudo é escapado na geração do XML — o feed nunca fica inválido. |
| Deploy/cold start na Vercel | Sem cache em memória, a função faz uma busca e se reconstrói; funciona. |
| Nada para atualizar | Nenhum commit vazio no GitHub (o histórico só ganha commits com post novo). |
| Dependências quebrando | **Não há nenhuma.** Só `fetch` nativo do Node ≥ 20. Nada de `npm install` para apodrecer. |

Propositalmente **não** usamos scraping (Nitter, syndication etc.): essas fontes mudam sem aviso e são exatamente o "quebra fácil" que você quer evitar. A API oficial + cache é o caminho chato e confiável. (Detalhe: em testes, o endpoint não-oficial de syndication retornou corpo vazio — mais um motivo.)

---

## Modo A — GitHub (recomendado, custo zero de hospedagem)

Você só precisa de um repositório. O Actions roda a cada 30 min (configurável), commita o feed novo e o Pages publica.

### Passo a passo

1. **Crie o repositório** a partir desta pasta e envie o conteúdo:
   ```bash
   git init && git add . && git commit -m "x-rss" && git branch -M main
   git remote add origin https://github.com/SEU_USUARIO/SEU_REPO.git
   git push -u origin main
   ```
2. **Cadastre as credenciais** em *Settings → Secrets and variables → Actions*:
   - *Secrets*: `X_BEARER_TOKEN` **ou** (`X_API_KEY` + `X_API_SECRET`) — veja "Credenciais" abaixo.
   - *Variables*: `X_USERNAME` (seu @, sem o `@`). Opcional: `X_USER_ID`, `INCLUDE_REPLIES`, `INCLUDE_RETWEETS`, `INITIAL_MAX_RESULTS`.
3. **Ative o GitHub Pages**: *Settings → Pages → Build and deployment → Source: Deploy from a branch → Branch: `main` / `/ (root)`*.
4. **Dispare a primeira atualização**: *Actions → "Atualizar feed do X" → Run workflow*. Ele cria o primeiro `rss.xml` cheio.
5. Pronto. URL do feed:
   ```
   https://SEU_USUARIO.github.io/SEU_REPO/rss.xml
   ```
   Cole no seu leitor de RSS.

### Mudando a frequência (15 / 30 / 60 min)

Edite a linha do cron em [`.github/workflows/refresh.yml`](.github/workflows/refresh.yml):

```yaml
    - cron: "*/30 * * * *"   # a cada 30 min (padrao)
```

- a cada 15 min → `"*/15 * * * *"`
- a cada 60 min → `"0 * * * *"`

Limites do GitHub Actions: o cron pode atrasar alguns minutos em horários de pico, e workflows agendados só rodam na branch padrão. Como cada post novo gera um commit, o repositório não fica "parado" a ponto de o GitHub desativar o agendamento por inatividade.

> Quer trocar de intervalo **e** economizar leituras? Lembre: com `since_id`, o intervalo não multiplica o consumo — ciclos sem post novo custam zero leituras. 15 min é seguro.

---

## Modo B — Vercel

1. Em [vercel.com](https://vercel.com), **Add New → Project** e importe este repositório.
2. Em *Settings → Environment Variables*, cadastre: `X_USERNAME` e `X_BEARER_TOKEN` (ou `X_API_KEY`+`X_API_SECRET`). Opcional: `X_USER_ID`, `CRON_SECRET`, `REFRESH_INTERVAL_MINUTES`.
3. Deploy. URL do feed:
   ```
   https://SEU_PROJETO.vercel.app/rss.xml
   ```
4. (Opcional, recomendado) **Persistência real do cache**: o filesystem da Vercel é efêmero, então sem um armazenamento externo o `since_id` vive só na memória da instância (funciona, mas cold starts podem refazer buscas pequenas). Crie um banco **Upstash Redis gratuito**, copie a *REST URL* e o *REST Token* para `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN` e pronto — nenhum pacote necessário, a ferramenta fala com o Redis por HTTPS puro.

### E o agendamento na Vercel?

- O [`vercel.json`](vercel.json) já traz um cron **diário** (o máximo que o plano Hobby aceita — expressões mais frequentes *fazem o deploy do Hobby falhar*, por isso não coloquei `*/30` lá).
- Na prática o Hobby nem precisa de cron frequente: quando um leitor consulta `/rss.xml` e o cache está mais velho que `REFRESH_INTERVAL_MINUTES` (padrão 30), a função atualiza **antes de responder**. Como leitores consultam de tempos em tempos, o feed se mantém fresco sozinho.
- Para ter a atualização "empurrada" mesmo sem leitores, a cada 15/30 min, aponte um agendador externo gratuito para o endpoint protegido, ex.:
  - [cron-job.org](https://cron-job.org) (grátis): a cada 30 min, GET `https://SEU_PROJETO.vercel.app/api/refresh` com header `Authorization: Bearer <CRON_SECRET>`;
  - ou um workflow do GitHub Actions com `curl` no mesmo endpoint (adicione o segredo `CRON_SECRET` e a URL do seu projeto como secret/variable).
- Se você migrar para o Vercel **Pro**, pode trocar o cron do `vercel.json` para `"*/30 * * * *"` (só lá isso é aceito).

### Diagnóstico

`GET /api/health` mostra (sem expor segredos): config faltando, nº de posts em cache, último sucesso, último erro. É o primeiro lugar a olhar se "o feed parou".

---

## Credenciais da API do X

No [Developer Portal](https://developer.x.com) / [console.x.com](https://console.x.com), entre no seu App → *Keys and tokens*:

- **Opção A (mais simples):** copie o **Bearer Token** para `X_BEARER_TOKEN`.
- **Opção B:** copie **API Key** + **API Secret** para `X_API_KEY` / `X_API_SECRET`. A ferramenta troca os dois por um Bearer temporário a cada atualização (é assim que a OAuth2 app-only funciona) — então "só tenho a API key" também serve, desde que venha com o secret.

`X_USER_ID` é o ID numérico da sua conta. Para descobrir (1 leitura, uma vez):
```bash
curl -H "Authorization: Bearer SEU_TOKEN" \
  "https://api.x.com/2/users/by/username/SEU_USUARIO"
```
Se não informar, a ferramenta descobre e cacheia sozinha no estado.

## Variáveis de ambiente

| Variável | Padrão | Descrição |
|---|---|---|
| `X_USERNAME` | — | Sua conta (sem `@`). **Obrigatório** (ou `X_USER_ID`). |
| `X_BEARER_TOKEN` | — | Bearer Token da API. **Obrigatório** (ou o par abaixo). |
| `X_API_KEY` / `X_API_SECRET` | — | Alternativa ao Bearer. |
| `X_USER_ID` | — | ID numérico; evita o lookup repetido. |
| `INCLUDE_REPLIES` | `false` | Incluir respostas na timeline? (padrão: fora — feed limpo) |
| `INCLUDE_RETWEETS` | `true` | Incluir RTs? |
| `INITIAL_MAX_RESULTS` | `20` | Posts buscados na primeira vez (5–100). No plano gratuito, comece em 10. |
| `REFRESH_INTERVAL_MINUTES` | `30` | Modo Vercel: idade máxima do cache antes de revalidar na API. |
| `CRON_SECRET` | — | Protege `GET /api/refresh` (agendadores externos). Recomendado na Vercel. |
| `UPSTASH_REDIS_REST_URL` / `_TOKEN` | — | Persistência do cache na Vercel (opcional). |

## Testando

```bash
npm test          # testes unitários + stub local da API (zero rede real)
node --test       # idem
```

Localmente, para uma rodada manual:

```bash
cp .env.example .env   # preencha suas credenciais
node scripts/refresh.mjs
```

Isso atualiza `rss.xml` e `data/state.json` na raiz.

## O que tem no feed

- Título do item: primeira linha do post (RTs marcados com `RT:`).
- Corpo em HTML: texto com links reais (t.co expandido), `@menções`/`#hashtags` clicáveis, fotos embutidas, vídeo com link "assistir no X", bloco de citação/resposta, contadores (♥/🔁/💬).
- `guid` estável (URL do post): leitores nunca duplicam itens ao regenerar.
- `pubDate` real de cada post.

## Problemas comuns

- **Feed vazio na primeira vez** → rode o workflow manualmente (Actions → Run workflow) ou visite `/api/refresh` (Vercel, com segredo). Confira `/api/health` (Vercel) ou os logs da Action.
- **401** → Bearer Token inválido/revogado: gere outro no Developer Portal. Se usar Key+Secret, confira os dois.
- **403** → sem créditos/cota no pay-per-use, ou app sem permissão de leitura. Recarregue créditos no console; o feed segue servindo o cache até lá.
  - Se o detalhe do erro for *"must use keys and tokens from a developer App that is attached to a Project"* (403 `client-not-enrolled`): o token veio de um App antigo/não vinculado a Project no [Developer Console](https://console.x.com) — esses são rejeitados mesmo recém-gerados. Crie um **App novo dentro de um Project** no console, copie o Bearer Token *desse* app (e garanta créditos no projeto) e atualize o secret `X_BEARER_TOKEN`.
- **404** → `X_USERNAME` errado (sem `@`, sem espaços).
- **"não atualiza nunca" no GitHub** → o agendamento só roda na branch padrão; confira se a Action está habilitada e os secrets/variables foram cadastrados (Bearer em *Secrets*, não em *Variables*).
- **Deploy na Vercel falhou falando de cron** → você colocou intervalo menor que 1 dia num plano Hobby. Volte para o cron diário do `vercel.json` e use um agendador externo.

## Segurança

- Nunca commite `.env` (já está no `.gitignore`). Token só em Secrets (GitHub) / Environment Variables (Vercel).
- `data/state.json` contém só posts públicos + `since_id` — é para ser commitado mesmo, é ele que persiste o modo GitHub.
- `/api/health` não expõe nenhum segredo.

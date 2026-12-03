# Site público (widget e páginas de clientes)

Sem login. Tudo o que é público passa pelas Edge Functions do Supabase (`supabase/README.md`).

- `widget.js`: formulário do pedido para o site da agência. Colar o código que o TravelOS mostra
  em Definições, Formulários: `<div data-travelos-form="<slug>"></div><script src="https://propostas.<dominio>/widget.js" async></script>`.
  Sem `<style>` em linha: usa uma folha de estilos construída por script (funciona com CSP restrita no site da agência).
  Se o envio falhar por rede, o rascunho fica no `localStorage` do visitante.
- `/p/#<token>`: página do cliente para propostas (QUOTE) e documentação da viagem (TRIP_DOCS).
  O token vem do fragmento (`#`), que o navegador nunca envia a ninguém. `Referrer-Policy: no-referrer`.
  Único script de terceiros: Cloudflare Turnstile.

## Site da agência que mostra o formulário (CSP)

O `widget.js` corre no site da agência. Se esse site tiver Content-Security-Policy, tem de permitir:

- `script-src`: a origem do site público (`https://propostas.<dominio>`, onde está o `widget.js`) e `https://challenges.cloudflare.com` (Turnstile);
- `frame-src`: `https://challenges.cloudflare.com`;
- `connect-src`: a origem das funções (`VITE_FUNCTIONS_ORIGIN`, por exemplo `https://<ref>.functions.supabase.co`);
- `style-src`: nada de especial (o widget não usa `<style>` em linha nem atributos `style`; só propriedades CSS por script).

Essa origem do site da agência tem de constar também em `ALLOWED_ORIGINS` nas funções (ver `supabase/README.md`), senão o
navegador bloqueia o envio.

## Variáveis (build, públicas, sem segredos)

Ver `.env.example`. O build de produção falha se faltarem (`pnpm check` passa valores falsos só para compilar).

- `VITE_FUNCTIONS_ORIGIN`: endereço das funções, sem `/` final (ex.: `https://<ref>.functions.supabase.co`).
  Também entra na `connect-src` do `_headers` (substituído no build).
- `VITE_TURNSTILE_SITE_KEY`: chave pública do Turnstile.

## Publicar no Cloudflare Pages

1. Pages, ligar ao repositório, ramo de produção.
2. Build command: `pnpm install --frozen-lockfile && pnpm --filter @travelos/public-site build`
3. Build output directory: `apps/public-site/dist`
4. Variáveis acima em Settings, Environment variables (Production). Acrescentar também `NODE_VERSION=24.19.0`: o repositório
   fixa Node 24.19.0 e o pnpm 11 (campo `packageManager`), e o build do Cloudflare Pages usa a versão pedida por esta variável.
   O pnpm 11 vem pelo Corepack: se o build não o encontrar, usar como Build command
   `corepack enable && pnpm install --frozen-lockfile && pnpm --filter @travelos/public-site build`.
5. Domínio personalizado `propostas.<dominio-da-agencia>`. O registo DNS só se cria com o Rui (Tarefa 13).
6. No Supabase, `PUBLIC_SITE_ORIGIN` tem de ser esse domínio.
7. Cloudflare Turnstile: no widget (Turnstile, Hostname management) os nomes permitidos têm de incluir **o site da agência**
   (`www.<dominio-da-agencia>`, onde corre o `widget.js`) **e** `propostas.<dominio-da-agencia>` (páginas dos clientes). Se faltar um,
   o desafio falha nesse sítio.

## Testes

- Unitários (jsdom): `pnpm test` (fazem parte do `pnpm check`).
- Navegador, com funções simuladas e a CSP real: não faz parte do `pnpm check`.
  `PUBLIC_SITE_SHOTS_DIR=<pasta> pnpm exec playwright test -c apps/public-site/e2e/playwright.config.ts --trace off`

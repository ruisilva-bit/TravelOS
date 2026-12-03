# Supabase: porta para a internet (Tarefa 13)

Esta pasta contém o que o Supabase precisa para receber pedidos do site e das páginas públicas
de propostas. Nada aqui está ligado a um projeto Supabase real ainda: a criação é o passo 13.
O servidor CT200 nunca fica exposto; fala com o Supabase só pelo utilizador de base de dados
`travelos_sync`.

## Passos (a fazer na Tarefa 13)

1. **Criar o projeto** no Supabase (conta do Rui), região na Europa.
2. **Correr o SQL**: abrir o SQL Editor e colar o conteúdo de `migrations/0001_exchange.sql`.
   Só se corre uma vez. Se for preciso mudar algo, cria-se `0002_...`; nunca se edita este.
3. **Criar o utilizador do CT200** (role `travelos_sync` já existe, sem senha). Escolher uma senha
   longa e gerada no momento (sem `/ + = @ :`: `openssl rand -base64 32 | tr -d '\n=/+'`), e correr
   `ALTER ROLE travelos_sync LOGIN PASSWORD '<senha>';`. A senha não vai para o repositório.
   O CT200 liga-se pelo _session pooler_ (IPv4, porta 5432). O URL, numa só linha, é exatamente:

   `postgresql://travelos_sync.<ref>:<senha>@<regiao>.pooler.supabase.com:5432/postgres?sslmode=verify-full&sslrootcert=/etc/travelos/credentials/supabase-ca.crt`

   `<ref>` é o identificador do projeto (Settings, General) e `<regiao>` o servidor do pooler que o Supabase mostra em
   Connect, Session pooler (por exemplo `aws-0-eu-west-1`). O utilizador do pooler é `travelos_sync.<ref>`, não só `travelos_sync`.
   Guardar o URL em `/etc/travelos/credentials/supabase-sync-url` (`0640 root:travelos`; ver `docs/DEPLOYMENT_MODEL.md`, "Ligação ao site").

   **Certificado (CA) do Supabase**: Settings, Database, SSL Configuration, "Download certificate"; copiar o ficheiro para o CT200 como
   `/etc/travelos/credentials/supabase-ca.crt` (`0644`). Com `verify-full` o cliente confirma a cadeia e o nome do servidor;
   nunca usar `sslmode=require` nem `no-verify`.

   **Teste de uma linha, no CT200** (como `travelos`, sem mostrar a senha no histórico: ler o URL do ficheiro):
   `psql "$(cat /etc/travelos/credentials/supabase-sync-url)" -c 'select current_user'`
   deve responder `travelos_sync`. Se falhar, o estado do gateway em Definições mostra a classe do erro
   (`TLS_ERROR`: CA errada ou em falta; `AUTH_FAILED`: utilizador/senha/ref; `HOST_UNREACHABLE`: região ou rede; `TIMEOUT`).

4. **Definir os segredos** das Edge Functions (Settings, Edge Functions, Secrets):
   - `TURNSTILE_SECRET`: chave secreta do Cloudflare Turnstile (criada pelo Rui).
   - `IP_HASH_SALT`: texto aleatório longo, gerado no momento. Serve para o `ip_hash`.
   - `PUBLIC_SITE_ORIGIN`: origem exata das páginas públicas, por exemplo `https://propostas.<dominio-da-agencia>`.
   - `ALLOWED_ORIGINS`: origens exatas separadas por vírgulas (sem `*`, sem caminho): o site da agência onde está o formulário
     (por exemplo `https://www.<dominio-da-agencia>`) e as páginas públicas. O CORS devolve a origem do pedido só se estiver na lista
     (`Vary: Origin`); sem estar, não envia `Access-Control-Allow-Origin`. `submit-form` e `form-definition` aceitam todas as origens
     da lista; `page-data`, `public-action`, `upload` e `download` aceitam só `PUBLIC_SITE_ORIGIN`.
     O `SUPABASE_DB_URL` já existe automaticamente.
5. **Publicar as seis funções** com a CLI, sem verificação de JWT (o site não tem login):
   `submit-form`, `public-action`, `upload`, `download`, `page-data`, `form-definition`. Por exemplo:
   `supabase functions deploy submit-form --no-verify-jwt`.
6. **Verificar o IP do cliente**: `clientIp` usa o cabeçalho `cf-connecting-ip` (Cloudflare). Se o
   tráfego não passar pela Cloudflare, usa o último salto de `X-Forwarded-For`. Confirmar no deploy qual
   dos dois chega às funções; o limite de pedidos depende disso.
7. **Testar à mão**: um formulário de teste deve devolver 201; um token inválido deve devolver 404.

## Verificação antes de ligar

As entradas `functions/<nome>/index.ts` são Deno e **não** são verificadas pelo `pnpm check` (nem o servidor CT200 tem o `deno`).
Antes do primeiro `supabase functions deploy`, num computador com Deno e a CLI do Supabase:

- [ ] `deno check supabase/functions/*/index.ts` sem erros;
- [ ] `supabase functions serve --no-verify-jwt` (com os segredos do passo 4 num `.env` local) e, contra esse servidor:
  - [ ] formulário de teste (`submit-form`) responde **201** e a linha aparece em `form_submissions`;
  - [ ] token inexistente em `page-data?token=<43 caracteres>` responde **404** (igual para revogado);
  - [ ] um link de teste publicado pelo CT200 responde a `page-data` com 200, `state.expired` falso e o resumo certo;
        um link expirado responde 200 com `expired: true` e a data (a página mostra "expirou em …");
  - [ ] `upload` de um PDF pequeno (depois de aceitar a proposta de teste) responde 201 e a linha aparece em `upload_blobs`;
  - [ ] `download?token=…&file=<uuid>` devolve o ficheiro como anexo; com token revogado ou expirado devolve 404.
- [ ] O `SUPABASE_DB_URL` das funções liga como `postgres` e as funções fazem `SET LOCAL ROLE service_role`. Isto só funciona se
      `postgres` for membro de `service_role`; confirmar no SQL Editor:
      `select pg_has_role('postgres', 'service_role', 'member');` tem de dar `true`. Se der `false`, as funções falham no primeiro pedido
      (erro de permissão) em vez de usar os privilégios mínimos.

## Regras que o CT200 tem de cumprir (Tarefa 9)

- Gerar o token de partilha com 32 bytes aleatórios em base64url (43 caracteres).
- Guardar e enviar só o SHA-256 dos 32 bytes do token (o mesmo valor que o CT200 guarda no link, ADR-017). O token em bruto só existe no link.
- Recolher `form_submissions` e `public_events` e apagar depois de importar com sucesso.
- Chamar `purge_stale_exchange(now())` periodicamente; apaga o que não foi recolhido há 30 dias.

## Sincronização com o CT200: comportamento a saber

- Com `gateway.enabled` falso o worker não sincroniza, mas as alterações a orçamentos e formulários **ficam em fila**
  no CT200 (um registo por orçamento ou formulário, sem duplicar). Ao ativar, a fila é enviada de uma vez.
  Orçamentos enviados antes de ativar o gateway não entram na fila: reenvie-os ou altere-os.
- Os links `/p/#<token>` só são dados ao cliente quando o gateway está ativo **e** o processo da API consegue ler a
  credencial de sincronização no arranque; caso contrário continua o link da rede interna `/v/<token>`.
- Uma corrida de sincronização pára ao fim de 45 s e fica registada como parcial; o resto fica para a seguinte.
- Envios falhados repetem com espera de 30 s a duplicar (máx. 1 h); ao fim de 48 tentativas ficam como "mortos" e
  voltam à fila na primeira corrida bem-sucedida depois de falhas. Linhas recolhidas que falham localmente 10 vezes
  ficam no Supabase, são ignoradas e contam no estado.

## Dados dos viajantes, documentos e documentação da viagem (Tarefa 10b)

- O worker recolhe os eventos `TRAVELLER_DATA` (atualiza ou cria as pessoas do pedido) e depois os `upload_blobs`:
  valida o tipo pelos primeiros bytes, cifra o ficheiro (AES-256-GCM) no disco do CT200 e só então apaga a linha no
  Supabase. Um ficheiro cujo viajante ainda não tem dados fica no Supabase até os dados chegarem (a limpeza dos 30 dias
  aplica-se). Uploads com mais de 7 dias à espera, ou de um link cujos dados foram recusados (`TRAVELLER_REFUSED`), ficam como
  dead letters no Supabase até a equipa usar "tentar de novo". O estado do gateway mostra quantos uploads esperam e a idade do mais antigo.
- A chave é um **ficheiro simples** (32 bytes em bruto ou base64), por omissão `/etc/travelos/credentials/document-key`
  (`TRAVELOS_DOCUMENT_KEY_FILE` muda o caminho). **Não** é uma credencial systemd (`LoadCredential`): sem ela os serviços arrancam na
  mesma e a recolha de uploads pára com o erro `DOCUMENT_KEY_MISSING` no estado, sem apagar nada. Pasta dos ficheiros:
  `TRAVELOS_DOCUMENTS_DIR` (por omissão `/var/lib/travelos/documents`). A chave guarda-se à parte, nunca dentro da cópia de segurança dos ficheiros.
- Documentação da viagem: o CT200 publica `public_documents` com `kind = 'TRIP_DOCS'` e o payload
  `{schemaVersion: 1, trip: {title, startDate, endDate, items: [{title, description}]}, files: [{id, filename, mime, sizeBytes}]}`
  e os ficheiros em `published_files` (a chave é `(token_hash, id)`: o mesmo documento pode estar em vários links).
  Revogar o link apaga a página e os ficheiros. Quando o link **expira**, a página fica só como esqueleto (tipo, data de expiração e
  estado aceite; sem conteúdo nem ficheiros) para a pessoa ver "expirou em …" em vez de "não existe"; o esqueleto some 30 dias depois.
  Uma proposta marcada como expirada no CT200 fica igualmente como esqueleto. Link revogado: sempre o mesmo 404.

## Ficheiros

- `migrations/0001_exchange.sql`: tabelas, permissões, políticas RLS e a função de limpeza.
- Limites: formulário 64 KB, ações 256 KB, uploads 10 MB por ficheiro e 30 MB por link (20 ficheiros
  e 20 eventos por link; a partir daí 429). Corpos sem `Content-Length` no upload dão 411.
- Privilégios de `service_role`: só os que as funções usam (ver comentário no SQL). `travelos_sync` tem
  limite de 5 ligações e não pode criar objetos no esquema `public`.
- `functions/_shared/`: lógica pura em TypeScript (testada em Node com Vitest).
- `functions/<nome>/index.ts`: entradas Deno finas. Não são verificadas pelo `pnpm check`: ver "Verificação antes de ligar".
- `functions/_shared/form-answers.ts`: cópia byte a byte de `validateAnswers`; o teste
  `tests/supabase/functions/form-answers-sync.test.ts` falha se divergir da origem.

## Congelamento

`migrations/0001_exchange.sql` ainda não foi aplicado em nenhum projeto. Até à Tarefa 13 pode ser editado.
Depois de aplicado num projeto real fica congelado: alterações vão para `0002_...`.
`purge_stale_exchange` é executável só por `travelos_sync` (nem `service_role`, nem `anon`).

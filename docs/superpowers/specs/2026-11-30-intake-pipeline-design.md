# Pedidos do site, quadro de etapas e porta pública via Supabase — desenho (2026-11-30)

## Intenção (porquê)
O Rui quer que um pedido de viagem feito no site da agência entre sozinho no TravelOS — cliente criado ou reconhecido, pedido no quadro — e depois avance por etapas com o máximo de automação até a viagem acabar, para o agente só fazer o que exige julgamento (orçamentar, reservar). Hoje tudo isto é copiado à mão e os links de proposta só funcionam dentro do escritório.

## Objetivos
1. Formulários de pedido **configuráveis no TravelOS** e mostrados no site por um widget; nada de código por pergunta.
2. Pedido do site → cliente novo ou existente + pedido no quadro, sem intervenção.
3. **Quadro de pedidos** (kanban) com **etapas configuráveis**, cada uma de um **tipo** fixo que dá significado às automações.
4. Automações de etapa em todo o percurso (orçamento criado, proposta enviada, aceite, reformular, sem resposta, sinal recebido, documentos recebidos, reservas confirmadas, datas da viagem).
5. Propostas, aceitação, pedido de alterações, recolha de dados/documentos dos viajantes e entrega de documentação ao cliente a funcionar **fora do escritório**, via Supabase, sem abrir o CT200 à internet.

## Não-objetivos
- Pagamentos online ou reconciliação bancária (pagamento é transferência, gerido à parte; a app só regista "Sinal recebido"/"Pago").
- Email/WhatsApp automáticos (fica: texto pronto + botões mailto/wa.me, como hoje).
- Construtor visual de formulários "drag-and-drop pixel a pixel"; o aspeto do widget é parametrizado (cores, tipo de letra), não desenhado.
- Portal de cliente com login (continua proibido pelo ADR-016; tudo por links privados).

## Anti-objetivos (seria falhar mesmo "funcionando")
- O CT200 receber ligações da internet.
- Misturar dois clientes diferentes por engano na deteção de duplicados.
- Perder um pedido (por spam-filter, campo inválido, Supabase/CT200 em baixo).
- Dados pessoais/documentos ficarem esquecidos no Supabase depois de recolhidos.
- Custos, margens, fornecedores ou notas internas chegarem ao Supabase.

## Restrições
- Uma agência, CT200 em LAN (ADR-016); regras de AGENTS.md (dinheiro exato, allowlists explícitas para tudo o que é público, permissões no servidor, sem segredos no repo).
- Supabase: projeto do Rui, região UE, plano gratuito. Credencial (chave de acesso do TravelOS) é do Rui e fica só em `/etc/travelos/credentials/` no CT200; **nunca** a service_role key no site.
- Público só por links privados (token ≥ 256 bits, hash guardado, expiração, revogação — ADR-017).

## Abordagens consideradas
- **A — Supabase como porta para a internet (ESCOLHIDA pelo Rui).** CT200 só faz ligações de saída: recolhe (pull) pedidos/aceitações/alterações/documentos e publica (push) definições de formulário, propostas e documentação. Funciona com o escritório em baixo; CT200 nunca exposto. Custa: um projeto Supabase, uma credencial, mais peças (sincronização, publicação).
- B — Cloudflare Tunnel a expor `/v/*` e um endpoint de pedidos no CT200. Menos peças, mas CT200 alcançável e tudo falha com o escritório em baixo; contraria a ideia do Rui.
- C — Misto (Supabase para entrada, túnel para saída). Complexidade das duas sem resolver indisponibilidade das propostas.

## Desenho

### 1. Supabase (o que lá existe)
Tabelas no esquema `public` (nomes indicativos), todas com RLS ativa:
- `form_definitions` — formulários publicados (id, slug, versão, json da definição, estilo). **anon: SELECT**.
- `form_submissions` — respostas do site (id, form_id, form_version, answers jsonb, created_at, captcha_ok, ip_hash). **anon: INSERT só** (sem SELECT/UPDATE/DELETE).
- `public_documents` — páginas publicadas (proposta / documentação de viagem): id, token_hash, kind, html ou json snapshot, expires_at, revoked_at, latest bool. **Sem acesso anon direto**; leitura só via função/Edge Function que recebe o token.
- `public_events` — ações do cliente vindas da página pública: aceitar, pedir alterações, enviar dados de viajantes (id, document_id, kind, payload jsonb, created_at). **INSERT só via Edge Function** (valida token, estado, tamanho, captcha).
- Storage bucket privado `traveller-uploads` (cópias de documentos dos viajantes; upload só via URL assinada emitida pela Edge Function para um documento válido) e bucket privado `trip-documents` (vouchers/bilhetes publicados pelo TravelOS; download só via URL assinada de curta duração pedida com o token).
- Edge Functions (Deno): `public-page` (GET por token → HTML), `public-action` (POST aceitar/alterações/dados), `upload-url`, `download-url`. Rate-limit por IP hash; Cloudflare Turnstile no formulário do site e nas ações públicas.
- Acesso do TravelOS: um papel Postgres dedicado (ou chave de projeto com políticas) com SELECT+DELETE em `form_submissions`/`public_events`, INSERT/UPDATE em `form_definitions`/`public_documents`, e Storage nos dois buckets. **Não** a service_role.

### 2. Sincronização no CT200 (worker existente)
- Tarefa a cada 60 s: **pull** `form_submissions` e `public_events` → importa numa transação local → só depois de commit local apaga no Supabase (idempotente por id do Supabase guardado localmente; nunca perde, pode repetir sem duplicar).
- Documentos de viajantes: descarrega do bucket para o armazenamento privado do CT200, verifica tipo/tamanho, liga à pessoa/viagem, apaga no Supabase.
- **Push** quando algo muda localmente (via outbox existente): publicar/atualizar/despublicar formulários, propostas (snapshot já com allowlist — reutiliza `QuoteProposalV1` + renderer) e páginas de documentação. Revogar/expirar localmente → apagar/revogar lá.
- Retentativas com backoff; estado "Sincronização" visível nas Definições (última recolha, erros).
- Os links `/v/<token>` atuais no CT200 continuam a funcionar na LAN; os links enviados ao cliente passam a ser os do Supabase (ou do domínio da agência que aponta para a Edge Function).

### 3. Formulários configuráveis
- Em Definições → Formulários de pedido: vários formulários; cada um com título, texto de introdução, mensagem de agradecimento, estilo (cor principal, tipo de letra de uma lista segura, cantos), e campos.
- **Campos fixos obrigatórios**: nome, email **ou** telefone (pelo menos um), consentimento RGPD (texto configurável).
- **Campos livres**: texto, texto longo, número, data, intervalo de datas, escolha única, escolha múltipla, sim/não, país; obrigatório sim/não; texto de ajuda.
- **Papel do campo** (opcional): Destino, Datas da viagem, Adultos, Crianças, Orçamento indicativo, Origem/partida — estes alimentam o pedido e o orçamento.
- **Publicar** cria uma nova versão imutável; respostas guardam a versão e o rótulo das perguntas tal como estavam.
- **Widget**: script JS pequeno (sem dependências) servido pelo Supabase/CDN, incluído no site com `<div data-travelos-form="slug"></div><script src=…>`; lê a definição, desenha, valida no cliente (e outra vez na importação), Turnstile, envia para `form_submissions`, mostra o agradecimento. Acessível, mobile-first, pt-PT.

### 4. Importação de um pedido
- Normaliza email (minúsculas) e telefone (E.164 com +351 por omissão).
- **Correspondência** (decisão do coordenador, mais estrita por causa do anti-objetivo): liga automaticamente só se (email exato OU telefone exato) **e** o apelido coincidir (sem acentos/maiúsculas) com uma pessoa existente → cliente onde essa pessoa é contacto principal (se for de vários, o mais recente). Emails/telefones partilhados por famílias com apelidos diferentes, ou só semelhança de nome → cliente novo marcado **"possível duplicado"** com ligação aos candidatos; o agente pode **fundir** ou **manter separado**.
- Cria o **Pedido** (o lead atual, alargado) com: origem "Site · <formulário>", campos com papel mapeados (destino, datas, adultos, crianças, orçamento indicativo), respostas completas visíveis no cartão.
- Inválido/incompleto → entra na mesma com etiqueta **"Rever"**. Nada é descartado (spam bloqueado antes, no Turnstile/rate-limit).

### 5. Quadro de pedidos e etapas
- Entidade **Pedido** = o lead atual (passa a ser o fio condutor: cliente 1─N pedidos 1─N orçamentos; viagem criada a partir do aceite e ligada ao pedido).
- **Etapas configuráveis** (Definições → Etapas): nome, cor, ordem, **tipo** ∈ {NOVO, EM_TRABALHO, A_ESPERA_CLIENTE, GANHO, PERDIDO, EM_OPERACAO, CONCLUIDO}. Deve existir pelo menos uma etapa de cada tipo usado pelas automações. Motivos de perda configuráveis.
- Conjunto por omissão:
  Novo pedido (NOVO) → Em orçamentação (EM_TRABALHO) → Proposta enviada (A_ESPERA_CLIENTE) → A reformular (EM_TRABALHO) / Aceite (GANHO) / Sem resposta (PERDIDO) / Não quer (PERDIDO) → Aguarda pagamento e documentos (EM_OPERACAO) → Reservas em curso (EM_OPERACAO) → Pronto a viajar (EM_OPERACAO) → Em viagem (EM_OPERACAO) → Concluída (CONCLUIDO).
- **Automações** (cada uma movem o pedido para a etapa configurada como alvo desse evento; configurável qual etapa é o alvo, com os valores por omissão acima):
  - pedido importado → Novo pedido;
  - primeiro orçamento criado → Em orçamentação;
  - proposta enviada → Proposta enviada + lembrete "Contactar cliente" a 3 dias (configurável);
  - cliente pede alterações → A reformular (comentário anexado; nova versão do orçamento parte daí);
  - cliente aceita → Aceite → **viagem criada automaticamente** (conversão existente) → Aguarda pagamento e documentos; mensagem pronta (o agente envia com um clique — sem envio automático, ver não-objetivos) com valor do sinal, IBAN da agência e link para dados/documentos dos viajantes;
  - validade expira sem resposta → Sem resposta;
  - agente marca "Não quer" → pede motivo → Não quer;
  - agente marca **Sinal recebido** e dados+documentos de todos os viajantes recebidos → Reservas em curso;
  - todas as reservas da viagem confirmadas (com localizador) → Pronto a viajar (cada linha do orçamento aceite gera uma reserva por fazer);
  - agente publica a documentação (vouchers, bilhetes, itinerário) → link "Documentação da viagem" preparado (mensagem pronta, o agente envia);
  - dia de partida → Em viagem; dia de regresso → Concluída.
  - Arrastar à mão no quadro é sempre possível; regista-se quem moveu.
- Quadro: colunas por etapa (ordem configurada), cartões com cliente, destino, datas, valor, dias na etapa, etiquetas (Rever, possível duplicado, lembrete vencido); filtros; contagem e valor por coluna.

### 6. Página pública da proposta (via Supabase)
- Mesmo conteúdo/estilo atual (`renderProposalPage`), publicado como snapshot; botões **Aceitar** e **Pedir alterações** (texto livre ≤ 2000) → `public_events`.
- Depois de aceite: secção "Próximos passos" com valor do sinal, IBAN, prazo do saldo e **formulário de dados dos viajantes** (por viajante: nome como no documento, data de nascimento, nacionalidade, tipo/nº/validade do documento) + upload de cópias (PDF/JPG/PNG ≤ 10 MB cada).
- Página "Documentação da viagem": itinerário final + ficheiros para descarregar (URLs assinadas de curta duração).

### 7. Dados e privacidade
- Supabase só guarda: definições de formulário, submissões e eventos **até serem recolhidos** (apagados depois), snapshots públicos com allowlist e ficheiros de/para clientes enquanto o link estiver ativo (apagados na expiração/revogação).
- Documentos de viajantes no CT200: armazenamento privado cifrado/fora da pasta web, acesso só com `traveller.view_sensitive`.

## Decidido pelo Rui
- Páginas públicas (proposta, dados dos viajantes, documentação) no domínio da agência.
- Formulário no site alimenta a app automaticamente; cliente novo ou existente.
- Formulário configurável no TravelOS e mostrado no site (opção A).
- Etapas configuráveis; percurso: recebido → orçamentação → proposta enviada → aceite / reformular / sem resposta / não quer → pagamento + documentação do cliente → reservas → documentação enviada ao cliente.
- Pagamentos por transferência, geridos fora da app (só marcação manual).
- Supabase como porta para a internet (abordagem A).

## Deixado ao construtor
- Esquema exato das tabelas/funções Supabase e das migrações locais; nomes técnicos.
- Formato do snapshot publicado (HTML pronto vs JSON + renderer na Edge Function) — preferir reutilizar o renderer existente.
- Tecnologia do widget (vanilla TS compilado) e onde é alojado (Supabase Storage público vs Edge Function).
- Intervalos de sincronização e backoff; formato do estado de sincronização.
- Como fundir dois clientes (respeitando as regras de continuidade existentes).

## Decisões do coordenador (após revisão do construtor)
- **Ligação do CT200 ao Supabase**: um papel Postgres de login dedicado (`travelos_sync`) via *session pooler* (IPv4) com SQL direto; políticas/GRANTs só nas tabelas de troca. Sem service_role no CT200. As Edge Functions usam a service_role internamente (fica nos segredos do Supabase, nunca no site nem no CT200).
- **Ficheiros**: em vez de Storage + API, ficheiros de viajantes e documentação da viagem guardados em tabelas `bytea` de troca (`upload_blobs`, `published_files`, máx. 10 MB/ficheiro, 30 MB por pedido) escritas/lidas pelas Edge Functions e pelo CT200 via SQL. Uma só via de acesso, testável localmente com PostgreSQL.
- **Submissões do formulário passam por uma Edge Function** (`submit-form`) que valida Turnstile e rate-limit no servidor; `anon` não escreve diretamente em nenhuma tabela. `ip_hash` = HMAC(IP, sal em segredo do Supabase).
- **Supabase em baixo**: o widget mostra "Não foi possível enviar, tente novamente" e guarda o rascunho no navegador; aceite como limite. **Pausa por inatividade** do plano gratuito não ocorre porque o CT200 consulta a cada minuto; o monitor (plano de melhorias, Tarefa 10) alerta se a recolha falhar > 30 min.
- **Tokens**: gerados no CT200 no momento de partilhar (32 bytes), só o hash vai para o Supabase; o token bruto existe só no link/mensagem (igual ao ADR-017).
- **Aceitação**: regras atuais (só a última versão, dentro da validade, uma vez) avaliadas pela Edge Function no momento do clique e de novo na importação usando a hora do clique; versão antiga mostra "Esta proposta foi atualizada". Depois de aceite, a página mostra "Próximos passos".
- **Página pública**: HTML pré-renderizado no CT200 (renderer atual) e publicado como snapshot; ações por formulários POST simples + Turnstile (CSP alargada apenas a Turnstile e ao endpoint de ações). Servida no **domínio da agência** (decisão do Rui): subdomínio (ex.: `propostas.<dominio-da-agencia>`) alojado num serviço de páginas estáticas gratuito (Cloudflare Pages ou Netlify — escolha do construtor); a página estática lê o snapshot e envia as ações através das Edge Functions do Supabase. O registo DNS é criado só com aprovação do Rui no momento; o widget do formulário é servido do mesmo subdomínio.
- **Pedido = lead**: estados atuais substituídos pelas etapas configuráveis; migração mapeia OPEN→Novo pedido, QUALIFIED→Em orçamentação, DISQUALIFIED→Não quer, WON→Aceite. Cliente 1─N pedidos 1─N orçamentos; viagem ligada ao pedido.
- **Etapas e automações**: cada evento aponta para um **id de etapa** (configurável); o tipo serve para validação, cores e métricas. Automações só fazem avançar (pela ordem das etapas), exceto ações do cliente (aceitar, pedir alterações) que se aplicam a partir de qualquer etapa antes de CONCLUIDO. Ator registado: "Automático" ou "Cliente (link)". Datas avaliadas em Europe/Lisbon.
- **Lembrete "contactar cliente"**: etiqueta no cartão + linha no ecrã Hoje (não há módulo de tarefas ainda).
- **Reservas**: já existem (`trip_ops.reservation`); a conversão em viagem já as cria — "todas confirmadas" = todas com estado CONFIRMED e localizador.
- **Documentos de viajantes no CT200**: cifrados na aplicação (AES-256-GCM) com chave em `/etc/travelos/credentials/document-key` (gerada no servidor na instalação), fora da pasta web, acesso só com `traveller.view_sensitive` (já existe). Uploads não recolhidos são apagados no Supabase ao fim de 30 dias com alerta ao agente.
- **Contas externas** (Supabase, Cloudflare Turnstile): criadas pelo Rui; as chaves entram no CT200/Supabase com a aprovação dele no momento.

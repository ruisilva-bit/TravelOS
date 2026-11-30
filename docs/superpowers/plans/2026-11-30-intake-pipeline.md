# Website Intake, Configurable Pipeline and Supabase Gateway Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Website requests flow automatically into TravelOS (customer created or matched), every request moves through configurable stages with automations, and customers use proposals, traveller-data forms and trip documents from anywhere through a Supabase gateway while CT200 stays closed to the internet.

**Architecture:** Local TravelOS keeps all business data. A Supabase project holds only exchange tables (form definitions out, submissions/customer actions/uploads in, allowlisted snapshots and files out) behind Edge Functions; the existing worker on CT200 pulls and pushes over a dedicated Postgres login. A new static `apps/public-site` (widget + public pages) is hosted on the agency's subdomain and talks only to the Edge Functions.

**Tech Stack:** TypeScript, Node 24.19.0, pnpm 11.21.0, PostgreSQL 18.6 (local) + Supabase Postgres, Supabase Edge Functions (Deno; logic in shared plain TS tested with Vitest), React 19 admin-web, Vite (public-site build), Cloudflare Pages + Turnstile.

**Spec:** `docs/superpowers/specs/2026-11-30-intake-pipeline-design.md`

**Supersedes:** `docs/superpowers/plans/2026-11-30-improvements.md` Task 5 (lead WON) — the pipeline replaces it. Improvements Task 6 ("Hoje") must read stages/flags from this plan when executed after it.

## Global Constraints

- CT200 never accepts inbound internet connections; all Supabase traffic is outbound from CT200.
- No service_role key on CT200 or in any browser code; CT200 uses login role `travelos_sync` (credential file `/etc/travelos/credentials/supabase-sync-url`, a postgres URL to the Supabase session pooler).
- Nothing INTERNAL_ONLY (supplier, NET, margins, internal notes, staff names) ever reaches Supabase; snapshots use explicit allowlist schemas.
- Public tokens: 32 random bytes generated on CT200, only SHA-256 stored remotely (ADR-017).
- Submissions/events/uploads are deleted in Supabase only after the local transaction that imported them committed; imports are idempotent by Supabase row id.
- Uploads: PDF/JPG/PNG only, ≤ 10 MB per file, ≤ 30 MB per request; unpulled uploads purged after 30 days.
- Customer matching auto-links only when (email exact OR phone exact E.164, default +351) AND surname matches (accent/case-insensitive); otherwise create + tag `POSSIBLE_DUPLICATE`.
- Automations only move forward by stage position, except customer actions (accept, request changes) which apply from any stage before a `CONCLUIDO` stage. Actor recorded: `STAFF` | `AUTOMATIC` | `CUSTOMER_LINK`. Dates evaluated in Europe/Lisbon.
- Messages to customers are ready-to-send text + mailto/wa.me buttons; nothing is sent automatically.
- Money: bigint minor units / decimal strings; copy pt-PT; dates via `apps/admin-web/src/format.ts`; deps pinned exactly; never edit applied migrations (next local migration `0006`).
- Every task ends with `pnpm check; echo EXIT=$?` → EXIT=0; synthetic emails classified with the scratchpad classifier, never obfuscated.
- Any action that creates credentials, DNS records or remote resources needs Rui's explicit approval at that moment.

## Review Focus

- The same submission pulled twice (crash after local commit, before remote delete) → exactly one request (Task 6 test `reimport is idempotent`).
- Customer accepts by clicking before `validUntil` but CT200 imports after it (offline office) → acceptance counts using the click time (Task 9 test `accept uses click time`).
- Family sharing one email, different surnames → new customer tagged possible duplicate, never auto-linked (Task 6 test `shared email different surname`).
- Upload of a 12 MB file or a `.docx` renamed `.pdf` → rejected with a pt-PT message, nothing stored (Task 8 test `rejects oversize and fake type`, Task 10 test `magic bytes check`).
- Deleting a stage that has cards or is an automation target → refused with an explanation (Task 2 test `cannot delete stage in use`).

---

### Task 1: Pipeline data model (migration 0006) — Haiku

**Files:** Create `migrations/0006_pipeline.cjs`; Modify `tests/integration/database-roles.test.ts` (chain → 0006); Test `tests/integration/pipeline.test.ts`

**Interfaces — Produces (SQL, schema `sales`):**
- `pipeline_stage(id uuid, agencyId, name ≤60, color char(7) '#rrggbb', position int, type text CHECK in ('NOVO','EM_TRABALHO','A_ESPERA_CLIENTE','GANHO','PERDIDO','EM_OPERACAO','CONCLUIDO'), archived bool default false, lockVersion)`; unique (agencyId, position) deferrable.
- `pipeline_automation(agencyId, event text, stageId)` PK (agencyId, event); events: `REQUEST_IMPORTED, QUOTE_CREATED, QUOTE_SENT, CUSTOMER_REQUESTED_CHANGES, CUSTOMER_ACCEPTED, QUOTE_EXPIRED, MARKED_LOST, READY_FOR_BOOKING, RESERVATIONS_CONFIRMED, TRIP_DOCS_PUBLISHED, TRIP_STARTED, TRIP_ENDED`.
- `lost_reason(id, agencyId, label ≤80, position, archived)` seeded: Preço, Datas, Escolheu outra agência, Desistiu, Sem resposta.
- `sales.lead`: add `stageId` (NOT NULL after backfill, same-agency FK), `stageChangedAt`, `lostReasonId NULL`, `tags text[] default '{}'` (values `REVIEW`, `POSSIBLE_DUPLICATE`, `FOLLOW_UP_DUE`), `depositReceivedAt NULL`, `source text default 'STAFF'` ('STAFF'|'WEBSITE'), `formAnswers jsonb NULL` (versioned payload `{formId, version, questions:[{key,label,type,value}]}`).
- `lead_stage_event(id, agencyId, leadId, fromStageId NULL, toStageId, actor text, staffPrincipalId NULL, reason text NULL, at)` insert-only.
- SECURITY DEFINER CAS functions (pinned search_path, EXECUTE to `travelos_admin_runtime` only): `sales.move_lead_stage(agency, lead, expectedLockVersion, toStage, actor, staff, reason)` → 'MOVED'|'STALE'|'NOT_FOUND'|'INVALID_STAGE'; `sales.upsert_pipeline_stage(...)`, `sales.archive_pipeline_stage(agency, stage)` → 'ARCHIVED'|'IN_USE'|'AUTOMATION_TARGET'; `sales.set_pipeline_automation(agency, event, stage)`.
- Seed the default stages of the spec §5 (13 stages in order) and automation targets for every agency; backfill leads: OPEN→Novo pedido, QUALIFIED→Em orçamentação, DISQUALIFIED→Não quer, any lead with an ACCEPTED quote→Aceite. Legacy `state` column stays for existing qualification rules.

- [ ] **Step 1:** Integration tests: default stages exist in order with types; backfill mapping for each legacy state; `move_lead_stage` stale → 'STALE'; history row per move; `cannot delete stage in use` (archive with cards → 'IN_USE', automation target → 'AUTOMATION_TARGET'); worker role has no access to the new tables; admin role has no UPDATE/DELETE on them. Run → FAIL.
- [ ] **Step 2:** Write the migration (copy guard/timeouts from `0005_agency_profile.cjs`), `pnpm db:migrations:verify --write`. Run → PASS.
- [ ] **Step 3:** `pnpm check; echo EXIT=$?` → EXIT=0; commit `feat(pipeline): configurable stages, automations and history (0006)`.

### Task 2: Pipeline engine + hooks — Haiku

**Files:** Create `packages/backend-core/src/modules/pipeline/domain/pipeline-engine.ts`, `.../application/staff-pipeline-operations.ts`, `packages/database/src/pipeline/*`; Modify quote use cases (`packages/backend-core/src/modules/quotes/application/*`: create, send, accept, request-changes hook point, expire), conversion to trip, `apps/worker/src/` (new `trip-dates-task.ts` daily 00:10 Lisbon, reuse `quote-expiry-task.ts` pattern); Test `packages/backend-core/test/pipeline/pipeline-engine.test.ts`, `tests/integration/pipeline.test.ts`

**Interfaces — Produces:**
- `type PipelineEvent = "REQUEST_IMPORTED" | … (12 as Task 1)`; `type Actor = "STAFF" | "AUTOMATIC" | "CUSTOMER_LINK"`.
- `decideMove(input: { current: {stageId: string; position: number; type: StageType}; target: {stageId: string; position: number; type: StageType} | null; event: PipelineEvent; actor: Actor }): { move: boolean; reason: "FORWARD" | "CUSTOMER_ACTION" | "BACKWARD_BLOCKED" | "CLOSED" | "NO_TARGET" }`.
- `PipelinePort.applyEvent(leadId, event, actor, note?)` used by every hook (same transaction as the triggering change).
- `staffPipelineOperations`: `listBoard({filter})`, `moveCard(leadId, expectedLockVersion, toStageId)` (STAFF moves any direction), `markLost(leadId, lostReasonId, note?)`, `markDepositReceived(leadId)`, stage/automation/lost-reason CRUD.
- READY_FOR_BOOKING fires when `depositReceivedAt` set AND traveller data for all travellers received (Task 10 sets that flag); RESERVATIONS_CONFIRMED fires when every reservation of the linked trip is CONFIRMED with a supplierReference; QUOTE_SENT also adds tag `FOLLOW_UP_DUE` 3 days later via the daily task if still in an A_ESPERA_CLIENTE stage.

- [ ] **Step 1:** Unit tests for `decideMove`: forward allowed; backward blocked for AUTOMATIC; customer actions allowed from any stage except CONCLUIDO; no target → NO_TARGET. Integration: create quote moves Novo→Em orçamentação; send → Proposta enviada; accept → Aceite then trip created and → Aguarda pagamento e documentos; expiry → Sem resposta; manual drag to Concluída then late accept → stays (CLOSED); trip start/end dates move cards. Run → FAIL.
- [ ] **Step 2:** Implement engine, ports, hooks, worker task. Run → PASS.
- [ ] **Step 3:** `pnpm check; echo EXIT=$?` → EXIT=0; commit `feat(pipeline): automation engine and hooks`.

### Task 3: Pipeline API + contracts — Haiku

**Files:** Create `packages/contracts/src/admin/pipeline/pipeline-v1.ts`, `apps/admin-api/src/pipeline-routes.ts`; Modify `apps/admin-web/src/api.ts`, route registration; Test `apps/admin-api/test/pipeline-routes.test.ts`

**Interfaces — Produces:** `GET /api/admin/pipeline/board` → `{stages:[{id,name,color,type,position,cards:[{leadId,customerName,destination,startDate,endDate,valueMinor?,daysInStage,tags,lockVersion}]}]}`; `POST /api/admin/leads/:id/move {toStageId, expectedLockVersion}`; `POST /api/admin/leads/:id/lost {lostReasonId, note?}`; `POST /api/admin/leads/:id/deposit-received`; `GET/PUT /api/admin/pipeline/stages`, `PUT /api/admin/pipeline/automations/:event {stageId}`, `GET/PUT /api/admin/pipeline/lost-reasons`. Permissions: board/move `sales.view`/`sales.edit`; configuration `agency.manage_settings`. Web client functions with the same names prefixed `admin` (e.g. `getAdminPipelineBoard`).

- [ ] **Step 1:** Route tests (auth, permissions, 409 stale, archive IN_USE → 409 with code). Run → FAIL. **Step 2:** Implement. Run → PASS. **Step 3:** check EXIT=0; commit `feat(pipeline): admin API`.

### Task 4: Board + stage settings UI — Sonnet

**Files:** Create `apps/admin-web/src/pipeline/{board-view.tsx,board-column.tsx,board-card.tsx,stage-settings-view.tsx,lost-dialog.tsx}`; Modify nav ("Pedidos" replaces "Leads" entry; `#/leads` keeps working), `app.tsx` routes `#/pedidos`, `#/definicoes/etapas`; Test `apps/admin-web/test/pipeline-board.test.tsx`

- [ ] **Step 1:** Tests: columns in configured order with count and total value; card shows customer, destination, dates, days in stage, tag pills (Rever, Possível duplicado, Contactar cliente); drag (and keyboard: card focus + Alt+←/→) calls move and rolls back on 409; dropping on a PERDIDO stage opens the lost-reason dialog; settings: add/rename/recolour/reorder/archive stage, IN_USE error message "Esta etapa tem pedidos ou é usada por uma automação."; automation table "Quando… → mover para…". Run → FAIL.
- [ ] **Step 2:** Implement with design-system components (add `KanbanColumn` to the design system if generic). Screenshots desktop/mobile (mobile: one column at a time with a stage selector) to scratchpad. Run → PASS.
- [ ] **Step 3:** check EXIT=0; commit `feat(pipeline-ui): board and stage settings`.

### Task 5: Configurable forms — model + API — Haiku

**Files:** Create migration `0007_request_forms.cjs`, `packages/contracts/src/forms/form-definition-v1.ts` (shared with public-site), `packages/backend-core/src/modules/forms/*`, `packages/database/src/forms/*`, `apps/admin-api/src/form-routes.ts`; Test `packages/contracts/test/form-definition-v1.test.ts`, `tests/integration/forms.test.ts`

**Interfaces — Produces:**
- `FormDefinitionV1 = { formId: uuid; slug: /^[a-z0-9-]{3,40}$/; version: int; title; intro?; thankYou; consentText; style: {primary:'#rrggbb'; font: 'system'|'serif'|'rounded'; radius: 0..24}; fields: Field[] }`, `Field = { key: /^[a-z][a-z0-9_]{1,40}$/; label ≤120; help? ≤300; type: 'text'|'longtext'|'number'|'date'|'daterange'|'select'|'multiselect'|'boolean'|'country'; required: bool; options?: string[] (select types, 1..30); role?: 'DESTINATION'|'TRAVEL_DATES'|'ADULTS'|'CHILDREN'|'BUDGET'|'ORIGIN' }`. Fixed fields always present with keys `name`, `email`, `phone`, `consent` (email-or-phone rule).
- `validateAnswers(def: FormDefinitionV1, answers: Record<string, unknown>): { ok: true; normalized } | { ok: false; issues: {key, code}[] }` — pure, shared by widget and import.
- Tables `sales.request_form` (draft json, lockVersion) and `sales.request_form_version` (immutable published json, publishedAt); the same migration adds `sales.lead.remoteSubmissionId text NULL UNIQUE` for Task 6; API: list/create/update draft/publish/unpublish (`agency.manage_settings`).

- [ ] **Step 1:** Contract tests (valid default form; invalid key/role duplicates; role/type mismatch e.g. ADULTS must be number; options required for select) and `validateAnswers` tests (required, email-or-phone, daterange order, number bounds). Integration: publish creates version N+1 immutable. Run → FAIL. **Step 2:** Implement. Run → PASS. **Step 3:** check EXIT=0; commit `feat(forms): configurable request form definitions`.

### Task 6: Request import + customer matching — Haiku

**Files:** Create `packages/backend-core/src/modules/intake/{matching.ts,import-request.ts}`, `packages/database/src/intake/*`; Test `packages/backend-core/test/intake/*.test.ts`, `tests/integration/intake.test.ts`

**Interfaces — Produces:** `normalizePhone(raw: string, defaultCountry = "PT"): string | null` (E.164); `matchCustomer(candidate: {email?; phone?; surname}, people: …) : {kind:'LINK', customerId} | {kind:'NEW', duplicateOf: customerId[]}`; `importSubmission(sub: {remoteId: string; formId; version; answers; submittedAt}): Promise<{leadId: string; created: boolean}>` — idempotent by `remoteId` (stored in `sales.lead.remoteSubmissionId`, unique — column created by Task 5's migration 0007), maps role fields, stores `formAnswers`, tags `REVIEW` when `validateAnswers` fails, fires `REQUEST_IMPORTED`.

- [ ] **Step 1:** Tests: `shared email different surname` → NEW + POSSIBLE_DUPLICATE; exact email+surname → LINK; phone "912 345 678" ≡ "+351912345678"; invalid answers → lead with REVIEW tag (never dropped); `reimport is idempotent`; role mapping fills destination/dates/adults/children. Run → FAIL. **Step 2:** Implement. Run → PASS. **Step 3:** check EXIT=0; commit `feat(intake): import website requests with safe customer matching`.

### Task 7: Customer merge — Haiku

**Files:** Create `crm.merge_customers` function in migration `0008_customer_merge.cjs`, use case `mergeCustomers(keepId, mergeId)` in `packages/backend-core/src/modules/crm/application`, route `POST /api/admin/customers/:keepId/merge {mergeCustomerId}` (`customer.edit`), UI button "Fundir com…" on POSSIBLE_DUPLICATE cards and customer record (Sonnet can do the 1 dialog in Task 4's style); Test `tests/integration/crm.test.ts` (extend)

- [ ] **Step 1:** Tests: leads, quotes, trips and people move to `keepId`; continuity triggers stay valid; merged customer archived (not deleted) and listed as merged; POSSIBLE_DUPLICATE tag cleared; other agency NOT_FOUND. Run → FAIL. **Step 2:** Implement. **Step 3:** check EXIT=0; commit `feat(crm): merge duplicate customers`.

### Task 8: Supabase exchange schema + Edge Function logic — Haiku

**Files:** Create `supabase/migrations/0001_exchange.sql`, `supabase/functions/_shared/{submit-form.ts,public-action.ts,upload.ts,download.ts,page-data.ts,turnstile.ts,rate-limit.ts}` (pure TS, no Deno APIs), thin Deno entrypoints `supabase/functions/<name>/index.ts`, `supabase/README.md`; Test `tests/supabase/exchange.test.ts` (runs the SQL on a disposable PG with emulated roles `anon`, `authenticated`, `service_role`, `travelos_sync`), `tests/supabase/functions/*.test.ts` (Vitest on `_shared`)

**Interfaces — Produces (remote tables, all RLS on, anon has NO table privileges):** `form_definitions(slug pk, version, definition jsonb, published_at)`; `form_submissions(id uuid, slug, version, answers jsonb, ip_hash, created_at)`; `public_documents(token_hash bytea pk, kind 'QUOTE'|'TRIP_DOCS', payload jsonb, latest bool, expires_at, revoked_at, accepted_at NULL)`; `public_events(id uuid, token_hash, kind 'ACCEPT'|'REQUEST_CHANGES'|'TRAVELLER_DATA', payload jsonb, clicked_at, created_at)`; `upload_blobs(id uuid, token_hash, traveller_index int, filename, mime, bytes bytea, created_at)`; `published_files(id uuid, token_hash, filename, mime, bytes bytea)`. `travelos_sync`: SELECT+DELETE on submissions/events/blobs; INSERT/UPDATE/DELETE on definitions/documents/files. Function handlers: `handleSubmitForm(req, deps) → Response` (Turnstile verify, rate limit 5/h per ip_hash, `validateAnswers` from Task 5 contracts, insert), `handlePublicAction`, `handleUploadInit/handleUpload` (size/type by magic bytes), `handleDownload` (token → file stream, `Content-Disposition: attachment`), `handlePageData(token)` → `{kind, payload, state:{latest, expired, accepted}}` or constant 404.

- [ ] **Step 1:** Tests: anon cannot select/insert any table directly; travelos_sync privileges exactly as listed; `rejects oversize and fake type`; Turnstile failure → 400 nothing stored; rate limit 6th request → 429; superseded/expired/revoked token → page-data `latest:false`/expired/404 constant; accept event records `clicked_at`. Run → FAIL. **Step 2:** Implement SQL + handlers + entrypoints. Run → PASS. **Step 3:** check EXIT=0 (add `tests/supabase` to the test runner config); commit `feat(gateway): Supabase exchange schema and edge function logic`.

### Task 9: Sync worker (pull/push) — Haiku

**Files:** Create `packages/database/src/gateway/{supabase-sync-repository.ts,local-gateway-repository.ts}`, `packages/backend-core/src/modules/gateway/application/gateway-sync.ts`, `apps/worker/src/gateway-sync-task.ts` (every 60 s); Modify `packages/config/src/instance-manifest.ts` (optional `gateway: {enabled: boolean, syncCredentialReference: 'systemd-credential:supabase-sync-url'}`), quote send/revise/revoke and trip-docs publish to enqueue push (existing outbox pattern); Test `tests/integration/gateway-sync.test.ts` (two disposable databases: local + emulated Supabase from Task 8 SQL)

**Interfaces — Produces:** `runGatewaySync(now): Promise<{pulledSubmissions; pulledEvents; pulledBlobs; pushed; errors}>`; pull order submissions → events → blobs; each item: local commit then remote delete; push: definitions on publish, quote snapshots (`QuoteProposalV1` + state) on send/revise/accept/revoke/expire, trip-docs snapshot + files on publish; revoke/expire → remote delete. Admin endpoint `GET /api/admin/gateway/status` → `{enabled, lastSuccessAt, lastError?, pendingPush}` shown in Definições.

- [ ] **Step 1:** Tests: `reimport is idempotent` across a crash between commit and delete (simulate by failing delete once); `accept uses click time` (event clicked before validUntil, imported after → ACCEPTED); REQUEST_CHANGES → stage A reformular + comment stored on lead; remote never receives INTERNAL_ONLY fields (poison NET/supplier and grep remote payloads); gateway disabled → task no-ops. Run → FAIL. **Step 2:** Implement. Run → PASS. **Step 3:** check EXIT=0; commit `feat(gateway): worker sync with Supabase`.

### Task 10: Post-acceptance flows — backend Haiku, UI Sonnet

**Files:** Migration `0009_traveller_documents.cjs` (`crm.person_document(id, agencyId, personId, leadId, kind, filename, mime, sizeBytes, storagePath, encryptionIv, sha256, uploadedAt)`, traveller-data status per lead), `packages/backend-core/src/modules/intake/traveller-data.ts`, `packages/database/src/documents/encrypted-file-store.ts` (AES-256-GCM, key file `/etc/travelos/credentials/document-key`, files under `/var/lib/travelos/documents` 0600), agency profile adds `iban` (validated, PT50…) and `paymentInstructions` text; admin-web: lead/quote record sections "Próximos passos" (deposit received toggle, traveller data checklist per traveller with document thumbnails/download), trip "Documentação" (upload vouchers PDF/JPG/PNG, publish → ready message with link), ready-message dialogs; Test integration + UI tests

**Interfaces — Consumes:** Task 2 `markDepositReceived`, events READY_FOR_BOOKING / TRIP_DOCS_PUBLISHED; Task 8 `TRAVELLER_DATA` payload `{travellers:[{index, givenNames, surname, birthDate, nationality, documentType:'PASSPORT'|'ID_CARD', documentNumber, documentExpiry}]}` + blobs; Task 9 sync. **Produces:** `messageForAcceptance(lead) → {text, mailtoUrl, whatsappUrl}` (sinal, IBAN, link to traveller data), `messageForTripDocs(lead)`.

- [ ] **Step 1:** Tests: traveller data updates persons (sensitive fields via existing CAS, needs `traveller.view_sensitive` to read); documents encrypted at rest (file bytes ≠ plaintext, decrypt roundtrip, sha256 matches); deposit + all travellers complete → READY_FOR_BOOKING; publish trip docs pushes files and fires TRIP_DOCS_PUBLISHED; messages contain amounts formatted pt-PT and IBAN; unpulled 30-day purge handled remotely (Task 8 SQL job) — assert alert shown in gateway status. Run → FAIL. **Step 2:** Implement backend (Haiku), then UI (Sonnet). Run → PASS. **Step 3:** check EXIT=0; commits `feat(intake): traveller data and encrypted documents`, `feat(ui): next steps, traveller documents and trip documentation`.

### Task 11: Form builder UI — Sonnet

**Files:** Create `apps/admin-web/src/forms/{forms-list.tsx,form-builder.tsx,field-editor.tsx,form-preview.tsx}`; route `#/definicoes/formularios`; Test `apps/admin-web/test/form-builder.test.tsx`

- [ ] **Step 1:** Tests: fixed fields shown locked; add/reorder (drag + Alt+↑/↓)/remove fields; role select only offers roles compatible with the type; publish shows version and the embed snippet `<div data-travelos-form="<slug>"></div><script src="https://<subdomínio>/widget.js" async></script>` with a copy button; live preview uses the same renderer as the widget (Task 12 exports `renderFormPreview`). Run → FAIL. **Step 2:** Implement. **Step 3:** check EXIT=0; commit `feat(forms-ui): request form builder`.

### Task 12: Public site (widget + pages) — Sonnet

**Files:** Create `apps/public-site/` (Vite multi-entry, no framework): `src/widget.ts` (exports `renderFormPreview(def)` for admin reuse; mounts into `[data-travelos-form]`), `src/proposal.ts` (page `p/index.html?t=<token>` — fetches page-data, renders with the existing `renderProposalPage` moved to `packages/proposal-renderer` (pure, shared by admin-api and public-site) plus Accept / Pedir alterações / Próximos passos forms), `src/trip-docs.ts` (`d/index.html?t=`), `public/_headers` (CSP: `default-src 'self'; script-src 'self' https://challenges.cloudflare.com; frame-src https://challenges.cloudflare.com; connect-src https://<project>.functions.supabase.co; img-src https: data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'`), `README.md` (deploy to Cloudflare Pages). Modify admin-api to import the moved renderer. Test `apps/public-site/test/*.test.ts` (jsdom), Playwright spec with mocked functions.

- [ ] **Step 1:** Tests: widget renders a definition, blocks submit without email/phone or consent, shows thank-you; network failure keeps the draft in `localStorage` and shows "Não foi possível enviar, tente novamente."; proposal page states (normal, accepted, superseded, expired) identical text to admin renderer; request-changes ≤ 2000 chars; traveller form per traveller with uploads and size/type errors; token taken from URL fragment-safe query and never sent to third parties (Referrer-Policy no-referrer). Run → FAIL. **Step 2:** Implement; build outputs < 50 KB gzip for `widget.js`. Run → PASS. **Step 3:** check EXIT=0 (add public-site to build/lint/test); commit `feat(public-site): website widget and customer pages`.

### Task 13: External setup with connectors — Coordinator (needs Rui at each approval)

- [ ] Rui creates (or authorises creating via MCP) the Supabase project (EU region) and Cloudflare account access.
- [ ] Apply `supabase/migrations/0001_exchange.sql`; deploy Edge Functions; set function secrets (Turnstile secret, IP-hash salt) — approval.
- [ ] Create `travelos_sync` login and install its URL at `/etc/travelos/credentials/supabase-sync-url` (0640 root:travelos); generate `/etc/travelos/credentials/document-key` (32 random bytes) — approval.
- [ ] Cloudflare: Pages project for `apps/public-site`, Turnstile site key, DNS CNAME `propostas.<domínio>` → Pages — approval for DNS.
- [ ] Enable `gateway.enabled` in `/etc/travelos/travelos.json`, deploy with `scripts/deploy.sh`; end-to-end: submit the real widget from a phone off the office network → request appears on the board < 2 min; send a proposal → open on phone → accept → stages advance → traveller data upload arrives encrypted → publish documents → download on phone.
- [ ] Rui pastes the embed snippet into the agency website.

---

Execution order: 1 → 2 → 3 → 4 (∥ 5) → 6 → 7 → 8 → 9 → 10 → 11 (∥ 12) → 13. Deploy to CT200 after 4, after 7, after 10 (gateway disabled until Task 13).

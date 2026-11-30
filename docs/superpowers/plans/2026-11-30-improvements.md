# TravelOS Improvements Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make TravelOS safer to deploy, faster to develop, and more useful day-to-day (Hoje dashboard, agency settings, lead won, shortcuts) without adding complexity.

**Architecture:** pnpm monorepo — React/Vite `apps/admin-web`, NestJS-shell + Express routes `apps/admin-api`, domain/application in `packages/backend-core`, PostgreSQL adapters in `packages/database`, Zod contracts in `packages/contracts`, shared UI in `packages/design-system`, ops scripts in `scripts/` + `deploy/systemd`. Follow the existing leads/quotes module pattern for every backend change.

**Tech Stack:** TypeScript, Node 24.19.0, pnpm 11.21.0, React 19, Vite 8, Vitest 4, Playwright, PostgreSQL 18.6, node-pg-migrate, Zod, bash/systemd/Caddy.

**Spec:** `docs/superpowers/specs/2026-11-30-improvements.md`

## Global Constraints

- Money: bigint minor units in backend, decimal strings in JSON/UI; never JS floats.
- UI copy pt-PT; all date/time formatting only through `apps/admin-web/src/format.ts`.
- New dependencies pinned to an exact version (`pnpm verify:pins` must pass).
- Never edit an applied migration; the next new migration is `migrations/0006_*.cjs` (0005 is the last applied on CT200).
- No internet exposure, DNS/TLS, firewall or new credentials.
- Each task ends with `pnpm check; echo EXIT=$?` → `EXIT=0` after the last edit, then a commit with trailer `Co-Authored-By: Claude <model> <noreply@anthropic.com>`.
- Synthetic test emails use reserved domains and are classified with `python3 -I <scratchpad>/classify-test-emails.py`; never obfuscate literals.

## Review Focus

- Deploy where the NEW build fails to start but migrations already ran → rollback must restart the previous build against the migrated DB and say "migrações já aplicadas" (Task 1 test `rollback after health failure keeps migrations`).
- Manifest with an unknown/old `releaseVersion` or `environment` → deploy aborts BEFORE restart, services untouched (Task 1 test `invalid manifest aborts before restart`).
- Acceptance of a quote whose lead is already DISQUALIFIED or WON → quote still ACCEPTED, lead untouched, no error to the customer (Task 5 test `accept keeps disqualified lead`).
- "Hoje" with zero data and with quotes whose `validUntil` is today → empty states render, today counts as "a expirar" (Task 6 tests `today boundary` and `empty dashboard`).
- Keyboard shortcuts while typing in a TextField/MoneyField/sheet cell → no navigation (Task 8 test `ignores shortcuts in editable fields`).

---

### Task 1: Safe deploy (validate, backup, rollback) — model: Haiku

**Files:**
- Create: `tooling/ci/validate-manifest.ts`
- Modify: `scripts/deploy.sh`, `package.json` (script `manifest:validate`), `docs/DEPLOYMENT_MODEL.md` (routine deploy + rollback)
- Test: `packages/config/test/validate-manifest-cli.test.ts`, `tooling/testing/deploy-script.test.ts`

**Interfaces:**
- Produces: `pnpm manifest:validate <path>` → exit 0 + `{"result":"PASS"}`; exit 1 + `{"result":"FAIL","issues":[...]}` (no secret values printed). Uses the existing manifest parser in `packages/config/src/instance-manifest.ts`.

- [ ] **Step 1:** Test `validate-manifest-cli.test.ts`: valid `deploy/manifests/travelos.example.json` → exit 0; a copy with `"compatibility":{"releaseVersion":"0.0.0-stage4"}` → exit 1 and stdout `result === "FAIL"`; output never contains the string value of any credential reference path. Run → FAIL (script missing).
- [ ] **Step 2:** Implement `tooling/ci/validate-manifest.ts` (tsx) reading the file, parsing with the config package schema + invariants, printing JSON. Run test → PASS.
- [ ] **Step 3:** Test `deploy-script.test.ts`: runs `bash -n scripts/deploy.sh`; and runs `scripts/deploy.sh` with PATH-stubbed `git`, `pnpm`, `sudo`, `curl`, `systemctl` (temp dir of fake executables that append their argv to a log) asserting order: fetch → install → build → `manifest:validate` → backup → migrate → restart → health; with the stub `pnpm manifest:validate` exiting 1 the log contains no `restart`; with stub `curl` failing the log contains a second `checkout --detach <previous-ref>`, a rebuild and a second restart, and the script exits 2 printing `ROLLBACK: versão anterior reposta (migrações já aplicadas)`.
- [ ] **Step 4:** Modify `scripts/deploy.sh`: record `PREV_REF=$(git rev-parse HEAD)` before checkout; after build run `pnpm manifest:validate /etc/travelos/travelos.json` (abort exit 1, services untouched); run `scripts/backup.sh` before `db:migrate` (abort on failure); on health failure: checkout `$PREV_REF`, install, build, restart, health; exit 2 with the message above (exit 3 if rollback health also fails). The test harness relies only on PATH stubs; no special dry-run mode is needed. Run tests → PASS.
- [ ] **Step 5:** Update docs; `pnpm check; echo EXIT=$?` → EXIT=0; commit `feat(deploy): validate manifest, backup before migrate, automatic rollback`.

### Task 2: Fast inner loop + parallel CI — model: Haiku

**Files:**
- Create: `tooling/ci/verify-fast.mjs`
- Modify: `package.json` (`check:fast`), `.github/workflows/ci.yml`, `AGENTS.md` (one line: use `check:fast` while iterating, `check` before done)

**Interfaces:**
- Produces: `pnpm check:fast` runs gates `format:check, lint, typecheck, test` with the same JSON output shape as `tooling/ci/verify-current.mjs` (`schemaVersion: 2`).

- [ ] **Step 1:** Implement `verify-fast.mjs` reusing the gate runner shape of `verify-current.mjs` (extract the shared runner into `tooling/ci/gate-runner.mjs`; both files import it). Note `typecheck` needs built output — run `build` only for packages typecheck reads, or reorder to `build` if required; measure and keep total < 2 min on CT200 (record the measured time in the commit body).
- [ ] **Step 2:** `ci.yml`: three jobs on `ubuntu-24.04` sharing setup (bootstrap + `actions/cache` keyed on `pnpm-lock.yaml` for the pnpm store): `static` (verify:pins, db:migrations:verify, auth:schema:verify, config:schema:check, format:check, lint, typecheck, test, architecture:check, test:security, security:scan), `db` (test:db), `build` (build, security:scan bundles, test:smoke). Keep `pnpm check` runnable locally unchanged.
- [ ] **Step 3:** Run `pnpm check:fast; echo EXIT=$?` → EXIT=0 and `pnpm check; echo EXIT=$?` → EXIT=0; commit `chore(ci): check:fast and parallel CI jobs`.

### Task 3: `pnpm dev:ui` with a mocked API — model: Sonnet

**Files:**
- Create: `apps/admin-web/dev/mock-api.ts` (Vite plugin), `apps/admin-web/dev/fixtures/*.ts` (move shared data out of `apps/admin-web/test/quote-fixtures.ts` so tests and dev use the same fixtures)
- Modify: `apps/admin-web/vite.config.ts` (plugin only when `TRAVELOS_MOCK_API=1`), `package.json` (`dev:ui`), `apps/admin-web/test/quote-fixtures.ts` (re-export from dev/fixtures)
- Test: `apps/admin-web/test/mock-api.test.ts`

**Interfaces:**
- Produces: `pnpm dev:ui` → Vite on `http://127.0.0.1:5173` with an authenticated owner session and in-memory CRUD for customers, leads, quotes (lines, send returns a fake token/url), trips, share links, agency profile; `GET /v/:token` returns a static note "Pré-visualização só no servidor".

- [ ] **Step 1:** Test `mock-api.test.ts`: plugin handler answers `GET /api/staff/session-context` 200 with all permission IDs; `POST /api/admin/customers` then `GET /api/admin/customers` lists it; responses parse with the real contracts from `@travelos/contracts/admin`. Run → FAIL.
- [ ] **Step 2:** Implement the plugin (Connect middleware, in-memory store seeded from fixtures; validate request bodies with the same contracts; never enabled in production build). Run → PASS.
- [ ] **Step 3:** `pnpm check; echo EXIT=$?` → EXIT=0 (production bundle must not contain the mock: extend `tooling/ci/scan-browser-bundles.mjs` check or add an assertion that `mock-api` string is absent from `apps/admin-web/dist`); commit `feat(dev): pnpm dev:ui with mocked API`.

### Task 4: Agency settings screen — model: Sonnet

**Files:**
- Create: `apps/admin-web/src/agency-settings-view.tsx`
- Modify: `apps/admin-web/src/app.tsx` (route `#/definicoes`), `apps/admin-web/src/workspace-view.tsx` (nav item "Definições", shown with `agency.view`)
- Test: `apps/admin-web/test/agency-settings-view.test.tsx`

**Interfaces:**
- Consumes: existing client functions for `GET/PATCH /api/admin/agency/profile` in `apps/admin-web/src/api.ts` (added in Q8; check names there).

- [ ] **Step 1:** Tests: renders current profile; saving sends PATCH with `expectedLockVersion`; invalid website (not `https://`) shows "O site tem de começar por https://"; without `agency.manage_settings` the form is read-only; 409 shows the existing conflict message. Run → FAIL.
- [ ] **Step 2:** Implement with design-system `PageHeader`, `Card`, `TextField`, `Button`, `StateMessage`; copy: title "Definições da agência", help "Estes dados aparecem nas propostas enviadas aos clientes." Run → PASS.
- [ ] **Step 3:** `pnpm check; echo EXIT=$?` → EXIT=0; commit `feat(settings): agency profile screen`.

### Task 5: Lead WON on proposal acceptance — model: Haiku

**Files:**
- Create: `migrations/0006_lead_won.cjs`
- Modify: `packages/backend-core/src/modules/sales/domain/lead.ts` (`LEAD_STATES` adds `"WON"`), lead contracts in `packages/contracts/src/admin/` (state enum), `packages/backend-core/src/modules/quotes/application/*` (acceptPublicQuote), `packages/database/src/sales/lead-repository.ts`, `apps/admin-web/src/leads-view.tsx` (filter + pill "Ganha", tone success)
- Test: `tests/integration/quotes.test.ts`, `tests/integration/leads.test.ts`, `packages/backend-core/test/sales/*`

**Interfaces:**
- Produces: SQL `sales.mark_lead_won(p_agency uuid, p_lead uuid) RETURNS text` ('WON' | 'ALREADY_WON' | 'NOT_ELIGIBLE'), SECURITY DEFINER, search_path pinned, EXECUTE to `travelos_admin_runtime`; eligible from `OPEN` and `QUALIFIED`; writes an `audit.lead_event` row like other transitions.

- [ ] **Step 1:** Integration tests: `accept marks qualified lead won` (state becomes WON, one audit event); `accept keeps disqualified lead` (DISQUALIFIED unchanged, quote ACCEPTED, public result still ACCEPTED); `second accept is ALREADY_ACCEPTED and does not add audit rows`; leads list filter `state=WON` returns it. Run → FAIL.
- [ ] **Step 2:** Migration 0006: extend the lead state CHECK and transition trigger to allow `QUALIFIED|OPEN → WON` only via the function; add the function and grant; checksums via `pnpm db:migrations:verify --write`. Extend database-roles chain expectations to 0006.
- [ ] **Step 3:** In `acceptPublicQuote`, when the result is `ACCEPTED`, call the lead port `markWon` in the same transaction; ignore `NOT_ELIGIBLE`. Domain/contract/UI updates. Run tests → PASS.
- [ ] **Step 4:** `pnpm check; echo EXIT=$?` → EXIT=0; commit `feat(leads): mark lead won when its proposal is accepted`.

### Task 6: "Hoje" dashboard — backend Haiku, UI Sonnet

**Files:**
- Create: `packages/backend-core/src/modules/today/application/staff-today-operations.ts`, `packages/database/src/today/today-repository.ts`, `packages/contracts/src/admin/today/today-v1.ts`, `apps/admin-api/src/today-routes.ts`, `apps/admin-web/src/today-view.tsx`
- Modify: `apps/admin-web/src/workspace-view.tsx` (overview page renders `TodayView`), `apps/admin-web/src/api.ts` (`getAdminToday`), route registration files
- Test: `tests/integration/today.test.ts`, `apps/admin-api/test/today-routes.test.ts`, `apps/admin-web/test/today-view.test.tsx`

**Interfaces:**
- Produces: `GET /api/admin/today` → `{ today: "YYYY-MM-DD", expiringQuotes: QuoteRef[], awaitingReply: QuoteRef[], acceptedNotConverted: QuoteRef[], upcomingTrips: TripRef[], balancesDue: BalanceRef[] }` where `QuoteRef = {id, number, title, customerName, validUntil, pvpFinal}`, `TripRef = {id, title, startDate, customerName}`, `BalanceRef = {quoteId, number, customerName, balance, balanceDueDate}`; each list ≤ 20, ordered by date ascending; "today" is computed in Europe/Lisbon; requires `quote.view` + `trip.view` (sections the caller cannot see are returned empty, not 403).

- [ ] **Step 1:** Integration tests: `today boundary` (SENT quote with validUntil = today appears in expiringQuotes and awaitingReply); `empty dashboard` (all lists empty); balances use the same calculation as quote totals (reuse `quoteTotals` from `quote-calculations.ts`); other agency data never appears. Run → FAIL.
- [ ] **Step 2:** Backend (Haiku): repository queries + use case + contract + route. Run → PASS; commit `feat(today): dashboard API`.
- [ ] **Step 3:** UI tests (Sonnet): five Cards with counts, each row links to `#/orcamentos/:id` or `#/viagens/:id`; EmptyState per card ("Nada para hoje."); money and dates through format helpers. Implement `today-view.tsx`. Run → PASS.
- [ ] **Step 4:** `pnpm check; echo EXIT=$?` → EXIT=0; commit `feat(today): Hoje dashboard screen`.

### Task 7: TanStack Query + split leads screen — model: Sonnet

**Files:**
- Create: `apps/admin-web/src/query-client.ts`, `apps/admin-web/src/leads/{leads-list.tsx,lead-detail.tsx,lead-form.tsx,use-leads.ts}`; test `apps/admin-web/test/file-size-limit.test.ts`
- Modify: `apps/admin-web/src/main.tsx` (QueryClientProvider), `apps/admin-web/src/leads-view.tsx` (becomes a thin router ≤ 80 lines), `package.json` of admin-web (`@tanstack/react-query` exact version)

**Interfaces:**
- Produces: `useLeads(filter)`, `useLead(id)`, `useLeadMutations()` hooks (query keys `["leads", filter]`, `["lead", id]`; invalidate both on mutation). Pattern documented in `docs/DESIGN_SYSTEM.md` §"Dados" for future screens.

- [ ] **Step 1:** Test `file-size-limit.test.ts`: every `apps/admin-web/src/**/*.tsx` ≤ 400 lines, with an explicit allowlist `["trip-workflows.tsx","app.tsx"]` (existing debt, to be removed later). Run → FAIL (leads-view.tsx 885).
- [ ] **Step 2:** Add the dependency (exact version), provider, hooks; split leads-view into the four files keeping all existing `apps/admin-web/test/leads-view.test.tsx` assertions passing unchanged (wrap renders with the provider in the test helper only). Run → PASS.
- [ ] **Step 3:** `pnpm check; echo EXIT=$?` → EXIT=0; commit `refactor(leads-ui): TanStack Query and split leads screen`.

### Task 8: Keyboard shortcuts — model: Haiku

**Files:**
- Create: `apps/admin-web/src/use-hotkeys.ts`, `apps/admin-web/src/shortcuts-dialog.tsx`
- Modify: `apps/admin-web/src/workspace-view.tsx` (mount hook + dialog)
- Test: `apps/admin-web/test/hotkeys.test.tsx`

**Interfaces:**
- Produces: `useHotkeys(bindings: Record<string, () => void>)` supporting two-key sequences `"g h"` (≤ 1 s between keys) and single keys `"?"`.

- [ ] **Step 1:** Tests: `g` then `c` sets `location.hash` to `#/clientes` (also h→`#/`, l→`#/leads`, o→`#/orcamentos`, v→`#/viagens`); `?` opens a Dialog listing the shortcuts in pt-PT; `ignores shortcuts in editable fields` (focus in input/textarea/select/contenteditable → no change); modifier keys (Ctrl/Alt/Meta) never trigger. Run → FAIL.
- [ ] **Step 2:** Implement. Run → PASS.
- [ ] **Step 3:** `pnpm check; echo EXIT=$?` → EXIT=0; commit `feat(ui): keyboard shortcuts`.

### Task 9: End-to-end critical flow (mocked) in CI — model: Sonnet

**Files:**
- Create: `tooling/testing/playwright/critical-flow.spec.ts`
- Modify: `playwright.config.ts` (webServer = `pnpm dev:ui` from Task 3 on 127.0.0.1:5173), `.github/workflows/ci.yml` (job `e2e`: install chromium with `pnpm exec playwright install --with-deps chromium`, run the spec with `--trace off`)

**Interfaces:**
- Consumes: Task 3 mock API; Task 2 CI layout.

- [ ] **Step 1:** Spec `critical-flow.spec.ts`: create customer → create lead for it → qualify → new quote from the lead → add 2 lines (Voos, Alojamento) with NET/PVP → apply target margin → summary PVP final updates → send → dialog shows link and message → mock marks it accepted → editor shows "Aceite por" banner and "Converter em viagem". Desktop 1280×800 and mobile 390×844 projects.
- [ ] **Step 2:** Run `pnpm exec playwright test tooling/testing/playwright/critical-flow.spec.ts --trace off` → PASS locally (Chromium in `~/.cache/ms-playwright`).
- [ ] **Step 3:** `pnpm check; echo EXIT=$?` → EXIT=0; commit `test(e2e): critical quote flow in CI`.

### Task 10: Off-box backup copy, restore drill, monitor — model: Haiku

**Files:**
- Create: `scripts/restore-drill.sh`, `scripts/monitor.sh`, `deploy/systemd/travelos-restore-drill.{service,timer}` (monthly, day 1 03:30), `deploy/systemd/travelos-monitor.{service,timer}` (every 5 min)
- Modify: `scripts/backup.sh` (copy failure → non-zero), `docs/DEPLOYMENT_MODEL.md` (install + env vars), `tooling/testing/deploy-script.test.ts` (from Task 1)

**Interfaces:**
- Produces: env vars read from `/etc/travelos/backup.env`: `TRAVELOS_BACKUP_COPY_TO` (rsync target, optional), `TRAVELOS_ALERT_NTFY_URL` (optional https URL). `monitor.sh` exit 0 healthy / 1 unhealthy, one JSON line `{"api":..., "lastBackupAgeHours":..., "diskPercent":...}`.

- [ ] **Step 1:** Tests (bash with PATH stubs, same harness as Task 1): backup with `TRAVELOS_BACKUP_COPY_TO` set and failing rsync → exit ≠ 0; unset → warning, exit 0; monitor with stub curl failing → exit 1 and one `curl -d` call to the ntfy URL when set, none when unset; backup age 27 h → unhealthy; disk 86 % → unhealthy; restore-drill restores into `travelos_drill_<date>`, compares counts of `crm.customer`, `sales.quote`, `trip_ops.trip`, drops the DB even on mismatch, exits 1 on mismatch. Run → FAIL.
- [ ] **Step 2:** Implement scripts + units. Run → PASS. `bash -n` on all scripts.
- [ ] **Step 3:** `pnpm check; echo EXIT=$?` → EXIT=0; commit `feat(ops): off-box backup copy, monthly restore drill, health monitor`.
- [ ] **Step 4 (coordinator, on CT200):** install the new units, run each once, record results; the owner supplies the backup destination and (optionally) the ntfy URL — until then the copy step stays disabled with a warning.

---

Execution order: 1 → 2 → 3 → (4, 5, 8 in parallel worktrees) → 6 → 7 → 9 → 10. Deploy to CT200 after 1, after 4–6, after 7–9; Task 10 Step 4 at the end.

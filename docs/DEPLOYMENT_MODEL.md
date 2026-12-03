# Deploying TravelOS on CT200

One agency, one server: a Debian 13 LXC (CT200) with PostgreSQL 18 (apt, cluster `18/main`, 127.0.0.1:5432),
the pinned Node 24.19.0 (from `tooling/ci/bootstrap-toolchain.sh`), two systemd services
(`travelos-api`, `travelos-worker`) and Caddy for the LAN. See ADR-016. Layout:

| What | Where |
| --- | --- |
| Code checkout (user `travelos`) | `/srv/travelos` |
| Node/pnpm toolchain | `/srv/travelos-toolchain` |
| Manifest (no secrets) | `/etc/travelos/travelos.json` |
| Secrets, one file each | `/etc/travelos/credentials/{admin-api-db,worker-db,staff-auth-realm,migrator-db}` |
| Backups | `/var/backups/travelos` |

The admin app and API are reachable on the LAN only. Nothing is public.

## First-time install (as root unless noted)

1. `useradd --system --create-home --home-dir /home/travelos --shell /bin/bash travelos`;
   `install -d -o travelos -g travelos /srv/travelos /srv/travelos-toolchain /var/backups/travelos`.
2. `apt install git curl rsync caddy postgresql-18`; clone the repo: `sudo -u travelos git clone <repo-url> /srv/travelos`.
   (If the source is a checkout in someone's home directory, `travelos` cannot read it, and `deploy.sh` runs `git fetch origin`:
   make a readable stand-in first, `git clone --bare <path> /srv/travelos-origin.git && chown -R travelos: /srv/travelos-origin.git`,
   clone from that, and later `git remote set-url origin <real-url>`.)
3. Create the database and roles: `sudo -u postgres psql -v database_name=travelos_prod -f /srv/travelos/deploy/database/bootstrap-database-and-roles.sql`.
   Then set a password for each login role (`ALTER ROLE travelos_admin_api PASSWORD '...'`, same for
   `travelos_worker` and `travelos_migrator`) and add a backup login:
   `CREATE ROLE travelos_backup LOGIN PASSWORD '...'; GRANT pg_read_all_data TO travelos_backup; GRANT CONNECT ON DATABASE travelos_prod TO travelos_backup;`
   (the bootstrap revokes `PUBLIC`, so the explicit `CONNECT` is required; if the role exists from an older install,
   `ALTER ROLE travelos_backup LOGIN NOREPLICATION INHERIT` instead of `CREATE ROLE`). Avoid `/ + =` in passwords
   (`openssl rand -base64 32 | tr -d '\n=/+'`).
4. Secrets: `install -d -m 750 -o root -g travelos /etc/travelos /etc/travelos/credentials`. Write each password
   (one line, no extra text) into `admin-api-db`, `worker-db`, `migrator-db`; put a long random string
   (`openssl rand -base64 48`) into `staff-auth-realm`. Then `chmod 640` and `chgrp travelos` every file.
   Document key (encrypted identity documents and trip vouchers, AES-256-GCM): `openssl rand -base64 32 > /etc/travelos/credentials/document-key`
   with the same `chmod 640` / `chgrp travelos`. It is a plain file read by the API and the worker (path override:
   `TRAVELOS_DOCUMENT_KEY_FILE`), not a `LoadCredential`: without it the services still start and the documents pause
   (status `DOCUMENT_KEY_MISSING`, nothing is dropped). Encrypted files live in `/var/lib/travelos/documents`
   (`TRAVELOS_DOCUMENTS_DIR`). Back the key up apart from the data: lost key = unreadable documents.
5. Manifest: `cp /srv/travelos/deploy/manifests/travelos.example.json /etc/travelos/travelos.json` and adjust the host
   name (it must match the Caddyfile site address).
6. Config files for the scripts, both `root:travelos 640`:
   `/etc/travelos/migrate.env` with `TRAVELOS_DB_HOST=127.0.0.1`, `TRAVELOS_DB_PORT=5432`, `TRAVELOS_DB_NAME=travelos_prod`,
   `TRAVELOS_DB_MIGRATOR_ROLE=travelos_migrator`, `TRAVELOS_DB_OWNER_ROLE=travelos_owner`,
   `TRAVELOS_DB_PASSWORD_FILE=/etc/travelos/credentials/migrator-db`;
   `/etc/travelos/backup.env` with `PGDATABASE=travelos_prod`, `PGUSER=travelos_backup`, `PGHOST=127.0.0.1`,
   `PGSSLMODE=disable` (loopback; the unit has no home directory for client certificates),
   `PGPASSFILE=/etc/travelos/pgpass` (a `127.0.0.1:5432:travelos_prod:travelos_backup:<password>` line, owned by `travelos`, mode **600**:
   libpq ignores a pgpass file with group access),
   and optionally `TRAVELOS_BACKUP_COPY_TO=user@nas:/path/`.
7. Allow the deploy user to restart the services: `/etc/sudoers.d/travelos` containing
   `travelos ALL=(root) NOPASSWD: /usr/bin/systemctl restart travelos-api travelos-worker`.
8. Install units and Caddy: `cp /srv/travelos/deploy/systemd/*.service /srv/travelos/deploy/systemd/*.timer /etc/systemd/system/` (not the `*.service.d` folders: see "Ligação ao site");
   `cp /srv/travelos/deploy/caddy/Caddyfile /etc/caddy/Caddyfile` (edit the host name);
   `systemctl daemon-reload && systemctl enable travelos-api travelos-worker travelos-backup.timer && systemctl enable --now caddy`;
   `systemctl start travelos-backup.timer`. Let `postgres` read the dumps for the restore drill: `usermod -aG travelos postgres`.
   If Caddy was already running with another config, `systemctl restart caddy` (use `restart`, not `reload`, if the old config had `admin off`).
   The LAN name is `travelos-dev`; CT200 itself resolves it locally (add `127.0.0.1 travelos-dev` to `/etc/hosts` only if it does not).
9. First deploy, as `travelos`: `cd /srv/travelos && scripts/deploy.sh` (or `scripts/deploy.sh origin/<branch>` while `main` does not
   have the code yet). It builds, migrates, starts the services and checks health. Check through Caddy: `curl -si http://travelos-dev/`
   (admin HTML), `curl -si http://travelos-dev/v/<43 x A>` (404 share page); the API's `/health/live` is only served on
   `127.0.0.1:3101` (with `-H 'Host: travelos-dev'`), Caddy does not proxy it.
10. Create the first Owner, as `travelos`, in an interactive terminal (it needs a real TTY; two steps, each prompts):
    `cd /srv/travelos && export PATH=/srv/travelos-toolchain/node-v24.19.0-linux-x64/bin:$PATH CREDENTIALS_DIRECTORY=/etc/travelos/credentials`,
    then `pnpm auth:bootstrap-first-owner issue-first-owner --manifest /etc/travelos/travelos.json` (asks for the Owner email, prints a
    one-time token; optional `--expires-in-minutes N`) and
    `pnpm auth:bootstrap-first-owner enroll-first-owner --manifest /etc/travelos/travelos.json` (asks email, display name, the token, a password).
    The LAN name `travelos-dev` is resolved to CT200 by the router DNS, so other computers need no hosts-file entry; open `http://travelos-dev`.

## Routine deploy

As `travelos`: `cd /srv/travelos && scripts/deploy.sh` (latest `origin/main`) or `scripts/deploy.sh <tag-or-sha>`.
If it fails it prints why; check `journalctl -u travelos-api -u travelos-worker -n 100`. To roll back, deploy the
previous commit (migrations only go forward, so a bad migration needs a new fixing migration or a restore).
Se uma atualização mudar permissões, as sessões abertas pedem para entrar de novo.

## Backups and the restore drill

The timer runs `scripts/backup.sh` every night at 02:30: a `pg_dump -Fc` to `/var/backups/travelos` **and** a tar of the
encrypted documents folder (`/var/lib/travelos/documents`, `TRAVELOS_DOCUMENTS_DIR`) with the same timestamp
(`travelos-<stamp>.dump`, `travelos-documents-<stamp>.tar`), 14 days kept, then an rsync of both to `TRAVELOS_BACKUP_COPY_TO`
if set (a warning if not; a backup on the same box is not enough). The unit runs as `travelos`, the owner of the 0700
documents folder, so it can read it (`ReadOnlyPaths=-/var/lib/travelos`). The files are already encrypted, so the tar is not
compressed. **The document key (`/etc/travelos/credentials/document-key`) is never in the backup**: keep a copy of it apart
(password manager or another machine). Without the key the restored files cannot be read.
Check: `systemctl list-timers travelos-backup.timer` and `journalctl -u travelos-backup -n 20`.

Try a restore every few months, into a scratch database, never over the live one:
`cd /tmp && sudo -u postgres /srv/travelos/scripts/restore.sh /var/backups/travelos/travelos-<stamp>.dump travelos_restore_test`.
It prints row counts for `crm.customer`, `trip_ops.trip`, `staff_access.staff_membership`; compare with the live
database, then `sudo -u postgres dropdb travelos_restore_test`. If `travelos-documents-<same stamp>.tar` is next to the dump,
the script prints the command to unpack it (it never overwrites the live folder by itself); to try it, set
`TRAVELOS_RESTORE_DOCUMENTS_TO=/tmp/documents-test` and check that a file opens with the key. To recover for real, restore into a new name, stop
the services, point the manifest at it (or rename databases), and start again.

## Ligação ao site (Supabase)

Só se faz quando o projeto Supabase já existe (`supabase/README.md`). Até lá, as unidades arrancam sem esta credencial.

1. Instalar a credencial: o URL de ligação (um só linha, formato em `supabase/README.md`, passo 3) em
   `/etc/travelos/credentials/supabase-sync-url`, `0640 root:travelos`; o certificado da CA do Supabase em
   `/etc/travelos/credentials/supabase-ca.crt` (0644).
2. Instalar as duas _drop-ins_ **só agora**: `install -D -m 644 /srv/travelos/deploy/systemd/travelos-api.service.d/gateway.conf /etc/systemd/system/travelos-api.service.d/gateway.conf`
   e o mesmo para `travelos-worker`. Cada uma só acrescenta `LoadCredential=supabase-sync-url:/etc/travelos/credentials/supabase-sync-url`.
   Se o ficheiro não existir, a unidade não arranca; por isso as drop-ins não fazem parte do `cp` do passo 8.
3. No manifesto `/etc/travelos/travelos.json` acrescentar o bloco `gateway` (exemplo em `deploy/manifests/gateway.example.json`; copiar a chave `gateway` e ajustar o domínio): `{"enabled": true, "syncCredentialReference": "systemd-credential:supabase-sync-url", "publicBaseUrl": "https://propostas.<dominio>"}`.
4. `systemctl daemon-reload && systemctl restart travelos-api travelos-worker`; o estado do gateway aparece em Definições.

Chave dos documentos: ver o passo 4 do primeiro arranque. A chave é guardada à parte, nunca dentro do mesmo arquivo dos ficheiros.

## Decisões conhecidas

- Validade dos links e orçamentos: é avaliada em UTC, fim do dia (23:59:59 UTC da data de validade). É um desvio deliberado da
  hora de Lisboa (até 1 h de diferença no verão); a rever mais tarde.

## Optional: public share links via Cloudflare Tunnel (later)

Customers open `/v/<token>` links. If you want them reachable from the internet, run `cloudflared` on CT200 with an
ingress rule for a public hostname that forwards **only the path `/v/*`** to `http://127.0.0.1:3101`
(the Host header must be the manifest admin host; set `httpHostHeader` in the ingress rule). Never route `/`, `/api/*`
or the admin hostname through the tunnel. This exposes the system to the internet (DNS, TLS), so it needs the
owner's go-ahead first. The tunnel is not set up by anything in this repository.

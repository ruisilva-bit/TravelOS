#!/usr/bin/env bash
# Restore a TravelOS dump into a NEW database and print key row counts to compare.
# Usage: scripts/restore.sh <dump-file> <target-db-name> [--replace]
# Without --replace, an existing target database is never touched.
# Documents: the dump's sibling archive (travelos-documents-<same stamp>.tar, made by backup.sh) is NOT unpacked
# automatically, to never overwrite live files. The script prints the exact command; to restore, stop the services,
# run it (it needs write access to the target folder, e.g. as the travelos user), and put the document key back
# (/etc/travelos/credentials/document-key, from your separate copy): without the key the files stay unreadable.
# Set TRAVELOS_RESTORE_DOCUMENTS_TO=<dir> to unpack the archive there right away (an empty or new folder).
# Connects with the usual PG* variables (needs CREATEDB; e.g. run as the postgres user).
set -euo pipefail

if [[ $# -lt 2 || $# -gt 3 ]]; then
  echo "Usage: $0 <dump-file> <target-db-name> [--replace]" >&2
  exit 2
fi
DUMP="$1"
TARGET="$2"
REPLACE="${3:-}"

[[ -f "${DUMP}" ]] || { echo "Dump not found: ${DUMP}" >&2; exit 1; }
[[ "${TARGET}" =~ ^[a-z][a-z0-9_]{2,62}$ ]] || { echo "Bad database name: ${TARGET}" >&2; exit 2; }
[[ -z "${REPLACE}" || "${REPLACE}" == "--replace" ]] || { echo "Unknown option: ${REPLACE}" >&2; exit 2; }

EXISTS="$(psql -d postgres -Atc "SELECT 1 FROM pg_database WHERE datname = '${TARGET}'")"
if [[ -n "${EXISTS}" ]]; then
  if [[ "${REPLACE}" != "--replace" ]]; then
    echo "Database ${TARGET} already exists. Use a new name, or pass --replace to drop it." >&2
    exit 1
  fi
  echo "Dropping existing database ${TARGET}"
  dropdb "${TARGET}"
fi

createdb "${TARGET}"
# --no-owner: the target may not have the travelos_* roles; ownership is not needed to inspect data.
pg_restore --no-owner --dbname "${TARGET}" "${DUMP}"

echo "Row counts in ${TARGET} (compare with the live database):"
for table in crm.customer trip_ops.trip staff_access.staff_membership; do
  printf '%-28s %s\n' "${table}" "$(psql -d "${TARGET}" -Atc "SELECT count(*) FROM ${table}")"
done

# The documents archive made with this dump (same timestamp), if there is one next to it.
ARCHIVE="$(dirname "${DUMP}")/$(basename "${DUMP}" .dump | sed 's/^travelos-/travelos-documents-/').tar"
if [[ -f "${ARCHIVE}" ]]; then
  if [[ -n "${TRAVELOS_RESTORE_DOCUMENTS_TO:-}" ]]; then
    mkdir -p "${TRAVELOS_RESTORE_DOCUMENTS_TO}"
    tar -C "${TRAVELOS_RESTORE_DOCUMENTS_TO}" --strip-components=1 -xf "${ARCHIVE}"
    echo "Documents restored into ${TRAVELOS_RESTORE_DOCUMENTS_TO} (needs the document key to be readable)"
  else
    echo "Documents archive found: ${ARCHIVE}"
    echo "To restore it (services stopped, live folder empty or moved aside):"
    echo "  tar -C /var/lib/travelos -xf ${ARCHIVE}   # recreates /var/lib/travelos/documents"
    echo "and put the document key back; without it the files cannot be read."
  fi
else
  echo "No documents archive next to the dump (${ARCHIVE}): the database was restored without its files."
fi

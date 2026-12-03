#!/usr/bin/env bash
# TravelOS nightly backup: pg_dump -Fc of the database plus a tar of the encrypted documents folder (same
# timestamp), keep 14 days, optional off-box copy of both.
# Runs as the `travelos` user via travelos-backup.timer (reads /etc/travelos/backup.env). That is also the owner of
# the 0700 documents folder, so the tar needs no extra permissions.
# The documents are AES-256-GCM files: the tar is NOT compressed (encrypted data does not shrink). The document KEY
# (/etc/travelos/credentials/document-key) is never part of the backup: keep a copy of it somewhere else.
# Env: PGDATABASE (default travelos_prod), PGUSER, PGHOST, PGPASSFILE for the dump user,
#      TRAVELOS_BACKUP_DIR (default /var/backups/travelos),
#      TRAVELOS_DOCUMENTS_DIR (default /var/lib/travelos/documents),
#      TRAVELOS_BACKUP_COPY_TO (optional rsync target, e.g. backup@nas:/volume/travelos/)
set -euo pipefail
# Dumps are readable by the travelos group only (the postgres user is a member, for restore.sh).
umask 027

DB="${PGDATABASE:-travelos_prod}"
DIR="${TRAVELOS_BACKUP_DIR:-/var/backups/travelos}"
STAMP="$(date +%Y%m%d-%H%M)"
FILE="${DIR}/travelos-${STAMP}.dump"
DOCS="${TRAVELOS_DOCUMENTS_DIR:-/var/lib/travelos/documents}"
DOCS_ARCHIVE="${DIR}/travelos-documents-${STAMP}.tar"

mkdir -p "${DIR}"
echo "Dumping ${DB} to ${FILE}"
# Write to a temp name first so a half-written dump is never mistaken for a good one.
pg_dump -Fc --dbname "${DB}" --file "${FILE}.partial"
mv "${FILE}.partial" "${FILE}"

ARCHIVED=""
if [[ -d "${DOCS}" ]]; then
  echo "Archiving ${DOCS} to ${DOCS_ARCHIVE}"
  # tar exits 1 when a file changed while it was read (an upload during the night): the archive is still usable
  # because every stored file is written once and never changed; any other failure stops the backup.
  status=0
  tar -C "$(dirname "${DOCS}")" -cf "${DOCS_ARCHIVE}.partial" "$(basename "${DOCS}")" || status=$?
  if [[ ${status} -gt 1 ]]; then
    rm -f "${DOCS_ARCHIVE}.partial"
    echo "Documents archive failed (tar exit ${status})" >&2
    exit 1
  fi
  mv "${DOCS_ARCHIVE}.partial" "${DOCS_ARCHIVE}"
  ARCHIVED="yes"
else
  echo "No documents folder at ${DOCS}: nothing to archive"
fi

echo "Removing dumps and document archives older than 14 days"
find "${DIR}" -maxdepth 1 \( -name 'travelos-*.dump' -o -name 'travelos-documents-*.tar' \) -mtime +14 -delete
find "${DIR}" -maxdepth 1 -name '*.partial' -mtime +1 -delete

if [[ -n "${TRAVELOS_BACKUP_COPY_TO:-}" ]]; then
  echo "Copying to ${TRAVELOS_BACKUP_COPY_TO}"
  rsync -a "${FILE}" "${TRAVELOS_BACKUP_COPY_TO}"
  if [[ -n "${ARCHIVED}" ]]; then
    rsync -a "${DOCS_ARCHIVE}" "${TRAVELOS_BACKUP_COPY_TO}"
  fi
else
  echo "WARNING: TRAVELOS_BACKUP_COPY_TO is not set; backup exists only on this machine." >&2
fi
echo "Backup OK: ${FILE}${ARCHIVED:+ and ${DOCS_ARCHIVE}}"

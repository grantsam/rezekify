#!/usr/bin/env bash
set -euo pipefail

# PostgreSQL custom-format backup for the Rezekify Docker database container.
# Restore usage (uses container env when POSTGRES_USER/POSTGRES_DB are not overridden):
#   docker exec -i rezekify_db sh -c 'pg_restore -U "${POSTGRES_USER:-rezekify_admin}" -d "${POSTGRES_DB:-rezekify}" --clean --if-exists' < path/to/backup.dump

CONTAINER_NAME="${CONTAINER_NAME:-rezekify_db}"
BACKUP_DIR="${BACKUP_DIR:-./backups}"
DB_NAME="${POSTGRES_DB:-rezekify}"
BACKUP_RETENTION_COUNT="${BACKUP_RETENTION_COUNT:-14}"
if ! [[ "${BACKUP_RETENTION_COUNT}" =~ ^[1-9][0-9]*$ ]]; then
    echo "[Backup] ERROR: BACKUP_RETENTION_COUNT must be a positive integer (got '${BACKUP_RETENTION_COUNT}')." >&2
    exit 1
fi
TIMESTAMP="$(date +%Y%m%d_%H%M%S)"
BACKUP_FILE="${BACKUP_DIR}/${DB_NAME}_${TIMESTAMP}.dump"

DOCKER_EXEC_ENV=()
if [[ -n "${POSTGRES_USER:-}" ]]; then
    DOCKER_EXEC_ENV+=(-e "POSTGRES_USER=${POSTGRES_USER}")
fi
if [[ -n "${POSTGRES_DB:-}" ]]; then
    DOCKER_EXEC_ENV+=(-e "POSTGRES_DB=${POSTGRES_DB}")
fi

mkdir -p "${BACKUP_DIR}"

echo "[Backup] Dumping ${POSTGRES_DB:-rezekify} from container ${CONTAINER_NAME} -> ${BACKUP_FILE}"
if ! docker exec ${DOCKER_EXEC_ENV[@]+"${DOCKER_EXEC_ENV[@]}"} "${CONTAINER_NAME}" sh -c 'pg_dump -U "${POSTGRES_USER:-postgres}" -d "${POSTGRES_DB:-rezekify}" -Fc' > "${BACKUP_FILE}"; then
    rm -f "${BACKUP_FILE}"
    echo "[Backup] ERROR: pg_dump failed; aborted." >&2
    exit 1
fi

if [[ ! -s "${BACKUP_FILE}" ]]; then
    rm -f "${BACKUP_FILE}"
    echo "[Backup] ERROR: Backup file is empty; aborted." >&2
    exit 1
fi

if ! docker exec -i "${CONTAINER_NAME}" pg_restore --list < "${BACKUP_FILE}" > /dev/null; then
    rm -f "${BACKUP_FILE}"
    echo "[Backup] ERROR: Backup archive validation (pg_restore --list) failed; aborted." >&2
    exit 1
fi

echo "[Backup] Success: ${BACKUP_FILE} ($(wc -c < "${BACKUP_FILE}") bytes)"

PRUNED_COUNT=0
DUMP_INDEX=0
while IFS= read -r old_dump; do
    [[ -z "${old_dump}" || ! -f "${old_dump}" ]] && continue
    DUMP_INDEX=$((DUMP_INDEX + 1))
    if (( DUMP_INDEX > BACKUP_RETENTION_COUNT )); then
        if [[ -f "${old_dump}" ]]; then
            rm -f -- "${old_dump}"
            PRUNED_COUNT=$((PRUNED_COUNT + 1))
        fi
    fi
done < <(ls -1t "${BACKUP_DIR}/${DB_NAME}_"*.dump 2>/dev/null || true)

echo "[Backup] Retention: kept newest <=${BACKUP_RETENTION_COUNT} dumps, pruned ${PRUNED_COUNT} old dump(s)."

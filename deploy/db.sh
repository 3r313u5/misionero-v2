#!/usr/bin/env bash
# Tareas puntuales. Los secretos llegan en el entorno privado de quien las lanza.
set +x
set -euo pipefail

fail() { printf '%s\n' "$1" >&2; exit 1; }
check_password() {
  [[ ${!1-} =~ ^[a-zA-Z0-9]{64}$ ]] || fail "Falta $1 o su formato es incorrecto"
}

[[ ${MISIO_SHA-} =~ ^[0-9a-f]{40}$ ]] || fail 'Se requiere el SHA completo del commit'
: "${MISIO_NETWORK:?Falta el nombre de la red privada de PostgreSQL}"
database=${MISIO_DATABASE:-misio}
[[ $database == misio || $database == misio_test ]] || fail 'Base ajena a MisioNero'
check_password SERVICE_PASSWORD_64_OWNER

image=misionero:$MISIO_SHA
revision=$(docker image inspect --format '{{ index .Config.Labels "org.opencontainers.image.revision" }}' "$image")
[[ $revision == "$MISIO_SHA" ]] || fail 'La imagen local no coincide con el commit'
[[ $(docker network inspect -f '{{.Internal}}' "$MISIO_NETWORK") == true ]] || fail 'La red debe ser interna'
run=(docker run --rm --pull=never --read-only --cap-drop=ALL --security-opt=no-new-privileges)

case ${1-} in
  provision)
    check_password SERVICE_PASSWORD_64_ADMIN
    check_password SERVICE_PASSWORD_64_APP
    [[ $SERVICE_PASSWORD_64_ADMIN != "$SERVICE_PASSWORD_64_OWNER" &&
       $SERVICE_PASSWORD_64_ADMIN != "$SERVICE_PASSWORD_64_APP" &&
       $SERVICE_PASSWORD_64_OWNER != "$SERVICE_PASSWORD_64_APP" ]] || fail 'Se requieren tres claves distintas'

    sql=$("${run[@]}" --network none "$image" cat db/provision.sql)
    [[ -n $sql ]] || fail 'Falta el SQL de provisión'
    export PGUSER=postgres PGHOST=postgres PGPORT=5432 PGDATABASE="$database"
    export PGPASSWORD="$SERVICE_PASSWORD_64_ADMIN"
    export MISIO_OWNER_PASSWORD="$SERVICE_PASSWORD_64_OWNER" MISIO_APP_PASSWORD="$SERVICE_PASSWORD_64_APP"
    printf '%s\n' "$sql" | "${run[@]}" -i --network "$MISIO_NETWORK" --user postgres \
      --tmpfs /tmp:rw,noexec,nosuid,size=1m,mode=1777 -w /tmp \
      -e PGHOST -e PGPORT -e PGUSER -e PGPASSWORD -e PGDATABASE \
      -e MISIO_OWNER_PASSWORD -e MISIO_APP_PASSWORD \
      --entrypoint sh postgres:18-bookworm -ec '
        umask 077
        mkdir db
        cat > db/provision.sql
        exec psql -X -v ON_ERROR_STOP=1 -f db/provision.sql
      '
    ;;
  migrate)
    export MIGRATION_DATABASE_URL="postgresql://misio_owner:$SERVICE_PASSWORD_64_OWNER@postgres:5432/$database"
    "${run[@]}" --network "$MISIO_NETWORK" -e MIGRATION_DATABASE_URL "$image" node db/migrate.ts
    ;;
  *) fail 'Usa bash db.sh provision o bash db.sh migrate' ;;
esac

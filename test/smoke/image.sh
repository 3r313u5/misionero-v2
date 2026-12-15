#!/usr/bin/env bash
# El proyecto y los secretos existen solo durante este trabajo de GitHub.
set +x
set -euo pipefail
[[ ${GITHUB_ACTIONS-} == true && $(uname -sm) == 'Linux aarch64' ]]
export MISIO_SHA="$GITHUB_SHA" PUBLIC_ORIGIN=https://127.0.0.1:8443
export MISIO_DATABASE=misio_test MISIO_NETWORK=misio-ci_datos
image="misionero:$MISIO_SHA"

docker build --platform linux/arm64 -t "$image" \
  --label "org.opencontainers.image.revision=$MISIO_SHA" .
[[ $(docker image inspect -f '{{.Os}}/{{.Architecture}}' "$image") == linux/arm64 ]]
docker image inspect -f '{{.Id}}' "$image" > "$RUNNER_TEMP/imagen.id"

for role in ADMIN OWNER APP; do
  password=$(openssl rand -hex 32)
  echo "::add-mask::$password"
  export "SERVICE_PASSWORD_64_$role=$password"
done
unset password

compose=(docker compose -p misio-ci -f deploy/compose.yaml -f test/smoke/compose.ci.yaml)
docker compose -f deploy/compose.postgres.yaml config --quiet
docker compose -f deploy/compose.yaml config --quiet
"${compose[@]}" up -d --wait --wait-timeout 90 postgres
bash deploy/db.sh provision
bash deploy/db.sh migrate

# La base no publica puertos. Las dos URL de prueba solo entran al proceso de tests.
export TEST_DATABASE_URL="postgresql://misio_app:$SERVICE_PASSWORD_64_APP@postgres:5432/misio_test"
export TEST_MIGRATION_DATABASE_URL="postgresql://misio_owner:$SERVICE_PASSWORD_64_OWNER@postgres:5432/misio_test"
docker run --rm --network "$MISIO_NETWORK" --user "$(id -u):$(id -g)" \
  --cap-drop=ALL --security-opt=no-new-privileges \
  --mount "type=bind,src=$PWD,dst=/repo,readonly" --workdir /repo \
  -e TEST_DATABASE_URL -e TEST_MIGRATION_DATABASE_URL -e CI=true \
  node:24-bookworm-slim sh -ec 'node --test test/store/*.test.ts'
unset TEST_DATABASE_URL TEST_MIGRATION_DATABASE_URL

unset SERVICE_PASSWORD_64_OWNER
"${compose[@]}" up -d --wait --wait-timeout 90 web
web=$("${compose[@]}" ps -q web)
[[ $(docker inspect -f '{{.Image}}' "$web") == "$(cat "$RUNNER_TEMP/imagen.id")" ]]
docker exec "$web" node -e '
  if (!URL.canParse(process.env.DATABASE_URL)) process.exit(1)
  const url = new URL(process.env.DATABASE_URL)
  if (process.getuid() === 0 || !url.password || url.username !== "misio_app" ||
      url.hostname !== "postgres" || url.pathname !== "/misio_test" ||
      Object.keys(process.env).some(k => /^(MISIO_|PG|POSTGRES_|MIGRATION_|TEST_|SERVICE_PASSWORD_|CI$)/.test(k))) {
    throw Error("Comprueba los permisos y las variables de la web")
  }
'
echo "MISIO_WEB_CONTAINER=$(docker inspect -f '{{.Id}}' "$web")" >> "$GITHUB_ENV"

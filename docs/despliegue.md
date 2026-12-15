# Entrega en Linux ARM64

La web y MCP comparten un proceso Node 24. PostgreSQL 18 es un recurso aparte, con un volumen propio y una red privada. La entrega funciona sin un equipo de desarrollo, un registro privado ni credenciales de despliegue en GitHub Actions.

## Qué comprueba GitHub Actions

[El flujo de ARM64](../.github/workflows/arm64.yml) usa el runner público estándar `ubuntu-24.04-arm` en PR y en cada push a `main`. Solo solicita `contents: read`. Instala con `npm ci` las versiones de `package-lock.json`, comprueba los tipos y ejecuta las pruebas de Node. Construye una imagen nativa con las dependencias de producción y la etiqueta `misionero:<sha>`.

La base y la web se arrancan como dos proyectos de Compose que solo comparten la red interna de datos, igual que en el despliegue. La prueba falla si la configuración del contenedor web contiene la clave del administrador. La base efímera `misio_test` se aprovisiona una vez. La tarea de migración de la imagen aplica el esquema. En esa red se ejecuta `node --test test/store/*.test.ts` con `TEST_DATABASE_URL` de `misio_app` y `TEST_MIGRATION_DATABASE_URL` de `misio_owner`. Las pruebas vuelven a aplicar la migración antes de que arranque la web. El único puerto publicado por la configuración de CI está ligado a la interfaz de bucle local del runner.

Playwright utiliza `https://127.0.0.1:8443`, un certificado efímero y un proxy de prueba que preserva `Host`. El perfil activa `MCP_ENABLED=true`, sin clientes registrados y sin IA. Se esperan `ai=false`, `mcpExample=true` y `mcpLink=false` en `GET /api/capabilities`. Las pruebas ejercitan el ejemplo público, el rechazo del acceso privado, la sesión segura, la protección CSRF, el aislamiento de invitados y la persistencia tras reiniciar la web. El chat devuelve `503 AI_UNAVAILABLE` y los controles del caso siguen disponibles.

Las pruebas de protocolo con clientes sintéticos se ejecutan por separado. Chromium prueba también el panel con un anfitrión simulado. La compatibilidad con cada asistente real, su consentimiento y la revocación en su cuenta requieren una comprobación independiente.

| Artefacto | Cuándo se guarda | Contenido |
| --- | --- | --- |
| `capturas-<sha>` | PR y push a `main` con pruebas superadas | `academia.png` y `agenda.png` en `escritorio/` y `movil/` |
| `misionero-<sha>-arm64` | Solo push a `main` con pruebas superadas | `misionero-<sha>-arm64.tar.gz`, su fichero `.tar.gz.sha256` y `misionero-<sha>-arm64.id` |

La CI conserva los artefactos. La publicación de la versión y la carga en el servidor son operaciones separadas. Quien publique debe comprobar el commit revisado y conservar los tres ficheros originales, incluido el identificador de imagen que se comprobó en el contenedor.

## Validar y cargar la imagen

Antes de desplegar, comprueba la capacidad libre de CPU, memoria y disco, las redes, la copia de seguridad y su recuperación. Las plantillas limitan la web a una CPU y 384 MiB, y PostgreSQL a una CPU y 512 MiB. Son límites iniciales que se deben contrastar con el servidor y las otras aplicaciones. Detén el despliegue si falta capacidad o requiere gasto.

La misma imagen puede mostrar dos identificadores. El almacén clásico de Docker enseña la huella de la configuración y el de containerd la del manifiesto OCI. El archivo `.id` recoge el que mostró la CI, que puede ser distinto del que muestre el servidor. Las dos huellas están dentro del archivo comprimido, así que se calculan a partir de él y se exige que tanto la CI como el servidor coincidan con una de ellas.

En el servidor ARM64, trabaja en un directorio privado nuevo con los tres ficheros. Exporta `MISIO_SHA` con los 40 caracteres del commit verificado. Contrasta el SHA-256 del archivo con el artefacto de la ejecución aprobada. Si la etiqueta ya existe con otro identificador, detente y conserva la versión existente.

~~~bash
set -euo pipefail
umask 077
[[ $MISIO_SHA =~ ^[0-9a-f]{40}$ ]]
base="misionero-$MISIO_SHA-arm64"
image="misionero:$MISIO_SHA"
checksum=$(sha256sum "$base.tar.gz")
[[ $checksum == "$(cat "$base.tar.gz.sha256")" ]]

# Huella de la configuración y huella del manifiesto OCI, leídas del archivo.
mkdir huellas
tar -xzf "$base.tar.gz" -C huellas manifest.json index.json
config=$(grep -oE '"Config": *"blobs/sha256/[0-9a-f]{64}"' huellas/manifest.json | grep -oE '[0-9a-f]{64}')
manifest=$(grep -oE '"digest": *"sha256:[0-9a-f]{64}"' huellas/index.json | grep -oE '[0-9a-f]{64}')
[[ $config =~ ^[0-9a-f]{64}$ && $manifest =~ ^[0-9a-f]{64}$ ]]
tar -xzf "$base.tar.gz" -C huellas "blobs/sha256/$config" "blobs/sha256/$manifest"
(cd huellas/blobs/sha256 && printf '%s  %s\n' "$config" "$config" "$manifest" "$manifest" | sha256sum -c --quiet)
grep -q "\"sha256:$config\"" "huellas/blobs/sha256/$manifest"

same_image() { [[ $1 == "sha256:$config" || $1 == "sha256:$manifest" ]]; }
same_image "$(cat "$base.id")"
docker image inspect "$image" >/dev/null 2>&1 || docker load --input "$base.tar.gz"
loaded=$(docker image inspect -f '{{.Id}}' "$image")
same_image "$loaded"
[[ $(docker image inspect -f '{{.Os}}/{{.Architecture}}' "$image") == linux/arm64 ]]
[[ $(docker image inspect -f '{{ index .Config.Labels "org.opencontainers.image.revision" }}' "$image") == "$MISIO_SHA" ]]
docker run --rm --pull=never --network none --read-only --cap-drop=ALL \
  "$loaded" cat deploy/db.sh > db.sh
test -s db.sh
~~~

Si el archivo no contiene exactamente una configuración y un manifiesto, el procedimiento se detiene. No lo sortees comparando solo la etiqueta. Anota las dos huellas con el commit. La etiqueta queda reservada a esa imagen y Coolify usa `pull_policy: never` para la web.

## Dos recursos en Coolify

Coolify entrega a cada componente todas las variables de su recurso, aunque la plantilla no las asigne a ese componente. Una configuración local correcta no evita que la web reciba la clave del administrador si comparte recurso con la base. Por eso la entrega usa dos recursos de servicio Compose dentro de un único proyecto, con variables independientes.

| | Recurso de base | Recurso web |
| --- | --- | --- |
| Plantilla | [compose.postgres.yaml](../deploy/compose.postgres.yaml) | [compose.yaml](../deploy/compose.yaml) |
| Único componente | `postgres` | `web` |
| Variables | `SERVICE_PASSWORD_64_ADMIN` | `MISIO_SHA`, `MISIO_NETWORK`, `PUBLIC_ORIGIN`, `DATABASE_URL` y, si procede, `MCP_ENABLED` y `MCP_CLIENTS` |
| Rol de PostgreSQL | Administrador, solo en este recurso | `misio_app`, solo en `DATABASE_URL` |
| Redes | `datos`, interna y con el alias `postgres` | La propia del recurso, por la que entra el proxy, y `datos` como red externa |
| Entrada | Sin dominio ni puertos | Dominio en `web` hacia el puerto interno 3000, sin puertos en el servidor |

La clave del propietario `misio_owner` no pertenece a ninguno de los dos. Se conserva en un almacén privado y solo llega a las tareas puntuales de provisión y migración.

| Variable privada | Dónde se guarda | Quién la recibe |
| --- | --- | --- |
| `SERVICE_PASSWORD_64_ADMIN` | Recurso de base | `POSTGRES_PASSWORD` del administrador y la provisión inicial |
| `SERVICE_PASSWORD_64_OWNER` | Almacén privado, fuera de Coolify | Solo provisión y migración |
| `SERVICE_PASSWORD_64_APP` | Almacén privado, fuera de Coolify | Solo la provisión. La web recibe esa clave dentro de `DATABASE_URL` |
| `DATABASE_URL` | Recurso web | La web, con el formato `postgresql://misio_app:<clave>@postgres:5432/misio` |

Usa una contraseña distinta por rol, aleatoria y alfanumérica de 64 caracteres. Limita a la administración el acceso a las variables de Coolify y a Docker en el servidor, porque quien puede inspeccionar un contenedor puede leer sus claves. Las tareas requieren Bash, permiso para usar Docker y las imágenes locales de la web y de PostgreSQL 18.

### Comprobar las plantillas sin desplegar

La verificación de aislamiento lee las plantillas, sin red ni Docker, y también se ejecuta en la CI. Falla si un recurso gana un componente, una variable ajena, un puerto o una red que no le corresponde. Los valores de estas órdenes son ficticios.

~~~bash
node --test test/deploy/plantillas.test.ts
SERVICE_PASSWORD_64_ADMIN=ficticia \
  docker compose -f deploy/compose.postgres.yaml config --quiet
MISIO_SHA=0000000000000000000000000000000000000000 MISIO_NETWORK=ejemplo_datos \
PUBLIC_ORIGIN=https://demo.example DATABASE_URL=postgresql://misio_app:ficticia@postgres:5432/misio \
  docker compose -f deploy/compose.yaml config --quiet
~~~

Esta comprobación no acredita lo que Coolify entrega a cada contenedor. Para eso están las [credenciales efectivas](#comprobar-las-credenciales-efectivas).

## Primer arranque

### 1. Recurso de base

1. Crea un servicio exclusivo con la plantilla de base, sin dominio, sin puertos publicados y con la conexión a la red compartida desactivada. Asigna solo la clave del administrador, que puede generar Coolify.
2. Arranca PostgreSQL 18 y espera a que esté sano. Anota el proyecto, el volumen `pgdata` montado en `/var/lib/postgresql` y el nombre efectivo de la red interna `datos`, que suele ser `<uuid_recurso_db>_datos`. Comprueba que `postgres` sea su alias y que solo la base esté conectada a esa red. No conectes el proxy a `datos`.
3. Exporta `MISIO_NETWORK` con el nombre efectivo de esa red. Deja `MISIO_DATABASE` sin definir para usar `misio`. Reserva `misio_test` para la CI. Usa el archivo `db.sh` extraído de la imagen verificada.
4. Inyecta en cada tarea sus secretos mediante un canal privado. Desactiva las trazas de shell. Evita imprimir el entorno, volcar la configuración interpolada o ejecutar un fichero `.env` como código.

El procedimiento valida el formato de las claves necesarias sin mostrar sus valores. Mantén las mismas claves al actualizar. Cambiar una variable de inicialización no rota una contraseña en un volumen existente.

### 2. Provisión única

Solo para un clúster nuevo y exclusivo con la base vacía, ejecuta `bash db.sh provision` con las claves de los tres roles. Extrae `db/provision.sql` de la imagen y lo entrega a un cliente efímero de PostgreSQL 18 mediante una carpeta temporal en memoria. El cliente recibe `PGHOST`, `PGPORT`, `PGUSER`, `PGPASSWORD`, `PGDATABASE`, `MISIO_OWNER_PASSWORD` y `MISIO_APP_PASSWORD`. Ejecuta `psql -X -v ON_ERROR_STOP=1 -f db/provision.sql`.

Conserva constancia de la finalización correcta. Si se pierde la respuesta, comprueba el estado de los dos roles y el esquema `misio` antes de actuar. Una base ya provisionada pasa directamente a la migración.

### 3. Migración

Antes de cada versión, comprueba la compatibilidad con el esquema anterior y conserva una copia recuperable. Ejecuta `bash db.sh migrate` con la clave del propietario. El contenedor efímero usa la misma imagen, sin puertos publicados, y recibe solo `MIGRATION_DATABASE_URL` de `misio_owner` para ejecutar `node db/migrate.ts`. Detente si falla. Ambas tareas quedan fuera de los recursos supervisados por Coolify.

### 4. Recurso web

1. En el mismo proyecto, crea **otro servicio** con la plantilla web, todavía sin dominio y con la conexión a la red compartida desactivada. Asigna `MISIO_SHA`, `MISIO_NETWORK` con el nombre anotado, `DATABASE_URL` y un `PUBLIC_ORIGIN` HTTPS canónico sin ruta ni barra final, por ejemplo `https://demo.example`. Si Coolify no propone alguna de estas variables, créala a mano. No copies variables del recurso de base ni uses variables compartidas del proyecto para las claves.
2. Antes de arrancar, revisa la configuración que genera Coolify. Debe contener solo `web`, sin puertos publicados. La red `datos` debe conservar `external: true` y el nombre anotado. Coolify puede añadir una red exclusiva de este recurso para el proxy.
3. **Si Coolify no respeta la red externa, detente aquí.** Deja la web parada y sin dominio y comunica el bloqueo. No unas los dos recursos mediante la red `coolify` ni otra red común, porque expondría la base a otras aplicaciones y el alias `postgres` podría resolver a una base ajena.
4. Arranca la web sin dominio y comprueba las credenciales efectivas, las redes y la salud. Sin acceso a la base, `GET /readyz` no responde 200 y el contenedor no llega a estar sano.
5. Asigna el dominio solo a `web`, con Traefik en la red exclusiva del recurso, destino HTTP interno al puerto 3000 y conservación de `Host`. La web pertenece a varias redes y el proxy no puede llegar a ella por `datos`. Comprueba que la ruta usa la red del proxy y, si hay que fijarla, usa la etiqueta `traefik.docker.network` con su nombre efectivo.
6. Repite la comprobación de credenciales después de asignar el dominio y en cada despliegue posterior, porque Coolify recrea el contenedor.

La plantilla mantiene `AI_GLOBAL_LIMIT` y `AI_PER_GUEST_LIMIT` a cero y prescinde de credenciales de IA. MCP empieza desactivado. Para el ejemplo público usa `MCP_ENABLED=true` y `MCP_CLIENTS=[]`. La vinculación requiere perfiles aprobados con `id`, `name`, `redirectUri` y `allowPropose`.

Comprueba `GET /healthz` y `GET /readyz` con respuesta 200, también desde la red interna. Verifica desde fuera el certificado, el origen, las capacidades y una decisión ficticia con una sesión nueva. Comprueba el aislamiento de una segunda sesión, la conservación de la primera tras un reinicio de la web y la salud de las demás aplicaciones. El reinicio normal conserva la base y no ejecuta las tareas administrativas.

Arranca siempre la base antes que la web y detenlas en el orden inverso. Si la red de datos se vuelve a crear, aunque conserve el nombre, despliega de nuevo la web para conectarla.

## Comprobar las credenciales efectivas

Usa los identificadores de los dos contenedores en `DB_CONTAINER` y `WEB_CONTAINER`. La comprobación muestra como mucho nombres de variables, nunca valores. Compara la clave del administrador mediante su SHA-256, de modo que la detecta en la web aunque tenga otro nombre o forme parte de una URL.

~~~bash
set -euo pipefail
names=$(docker exec "$DB_CONTAINER" bash -c 'compgen -e')
allowed='PATH|HOME|HOSTNAME|PWD|OLDPWD|SHLVL|_|LANG|GOSU_VERSION|PG_MAJOR|PG_VERSION|PGDATA'
allowed+='|POSTGRES_(USER|DB|PASSWORD)|SERVICE_PASSWORD_64_ADMIN|COOLIFY_.*|SERVICE_(FQDN|NAME|URL)_.*'
if grep -Ev "^($allowed)$" <<< "$names"; then
  echo 'Hay variables sin identificar en la base' >&2
  exit 1
fi

admin=$(docker exec "$DB_CONTAINER" bash -c 'printf %s "$POSTGRES_PASSWORD" | sha256sum')
admin=${admin%% *}
[[ $admin =~ ^[0-9a-f]{64}$ ]]
docker exec "$WEB_CONTAINER" node -e '
  const { createHash } = require("node:crypto")
  const { env, argv, exit } = process
  const allowed = new RegExp("^(PATH|HOME|HOSTNAME|NODE_ENV|NODE_VERSION|YARN_VERSION|PORT" +
    "|PUBLIC_ORIGIN|DATABASE_URL|AI_GLOBAL_LIMIT|AI_PER_GUEST_LIMIT|MCP_ENABLED|MCP_CLIENTS" +
    "|MISIO_SHA|MISIO_NETWORK|COOLIFY_.*|SERVICE_(FQDN|NAME|URL)_.*)$")
  const extra = Object.keys(env).filter(name => !allowed.test(name))
  const leaked = Object.values(env).flatMap(value => value.split(/[^a-zA-Z0-9]+/))
    .some(part => createHash("sha256").update(part).digest("hex") === argv[1])
  if (extra.length) console.error("Variables sin identificar en la web", extra.join(" "))
  if (leaked) console.error("La web contiene la clave del administrador")
  const db = URL.canParse(env.DATABASE_URL) ? new URL(env.DATABASE_URL) : {}
  const own = db.password && db.username === "misio_app" && db.hostname === "postgres" &&
    db.pathname === "/misio"
  if (!own) console.error("DATABASE_URL no corresponde a misio_app en la red de datos")
  if (extra.length || leaked || !own) exit(1)
' "$admin"
~~~

Una variable sin identificar detiene el despliegue hasta conocer su origen. No la añadas a la lista sin comprobar antes que no contiene una credencial.

Comprueba después las redes y la imagen en uso. Se necesitan la función `same_image` y las huellas calculadas al cargar la imagen.

~~~bash
[[ $(docker network inspect -f '{{.Internal}}' "$MISIO_NETWORK") == true ]]
docker network inspect -f '{{range .Containers}}{{println .Name}}{{end}}' "$MISIO_NETWORK"
docker inspect -f '{{range $name, $net := .NetworkSettings.Networks}}{{println $name}}{{end}}' "$WEB_CONTAINER"
docker port "$WEB_CONTAINER"
same_image "$(docker inspect -f '{{.Image}}' "$WEB_CONTAINER")"
~~~

En la red de datos solo deben figurar la base y la web. Entre las redes de la web deben estar la de datos y las exclusivas de su recurso, nunca `coolify` ni otra red de la base. `docker port` no debe mostrar nada.

## Separar un servicio que ya reunía los dos componentes

Conserva ese servicio como recurso de base, porque el volumen y la red de datos le pertenecen. Crear otra base dejaría los datos en el volumen anterior.

1. Retira la ruta pública, si existe, y detén solo la web. Confirma que hay una copia recuperable y guarda en el almacén privado la clave de `misio_app`.
2. Actualiza el servicio con la plantilla de base y elimina de sus variables todas las que no sean `SERVICE_PASSWORD_64_ADMIN`. Vuelve a desplegarlo para que el contenedor de PostgreSQL deje de recibirlas. Comprueba que conserva el volumen, las tablas, el nombre de la red, su carácter interno y el alias. No repitas la provisión.
3. El contenedor web anterior mantiene en su configuración las claves que recibió, aunque esté detenido. Retira únicamente ese contenedor, sin eliminar volúmenes ni redes.
4. Cambia en PostgreSQL la clave del administrador que llegó a la web, por ejemplo con `\password` en una sesión privada de `psql`, y actualiza después la variable del recurso de base.
5. Crea el recurso web como se indica en el [primer arranque](#4-recurso-web).

## Reversión

Conserva la etiqueta, las dos huellas de la imagen y la configuración anteriores. La reversión no elimina recursos, volúmenes, redes ni claves.

- **Falla el conector.** Desactiva `MCP_ENABLED` en el recurso web.
- **Falla la web.** Retira su ruta pública y detén solo el recurso web. La base sigue en marcha. Recupera el SHA anterior en `MISIO_SHA` únicamente con un esquema compatible y repite las comprobaciones de credenciales, salud y sesión.
- **Falla el aislamiento.** Deja la web parada y sin dominio. No recuperes una plantilla que reúna los dos componentes ni conectes los recursos por una red común.
- **El esquema es incompatible.** Mantén la ruta cerrada y ensaya la recuperación de la copia en un volumen aislado antes de cambiar el destino. Conserva el volumen original, las claves y los demás servicios intactos.

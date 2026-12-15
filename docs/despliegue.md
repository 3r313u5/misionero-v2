# Entrega en Linux ARM64

La web y MCP comparten un proceso Node 24. PostgreSQL 18 tiene un volumen propio y una red privada. La entrega funciona sin un equipo de desarrollo, un registro privado ni credenciales de despliegue en GitHub Actions.

## Qué comprueba GitHub Actions

[El flujo de ARM64](../.github/workflows/arm64.yml) usa el runner público estándar `ubuntu-24.04-arm` en PR y en cada push a `main`. Solo solicita `contents: read`. Instala con `npm ci` las versiones de `package-lock.json`, comprueba los tipos y ejecuta las pruebas de Node. Construye una imagen nativa con las dependencias de producción y la etiqueta `misionero:<sha>`.

La base efímera `misio_test` se aprovisiona una vez. La tarea de migración de la imagen aplica el esquema. En esa red se ejecuta `node --test test/store/*.test.ts` con `TEST_DATABASE_URL` de `misio_app` y `TEST_MIGRATION_DATABASE_URL` de `misio_owner`. Las pruebas vuelven a aplicar la migración antes de que arranque la web. El único puerto publicado por la configuración de CI está ligado a la interfaz de bucle local del runner.

Playwright utiliza `https://127.0.0.1:8443`, un certificado efímero y un proxy de prueba que preserva `Host`. El perfil activa `MCP_ENABLED=true`, sin clientes registrados y sin IA. Se esperan `ai=false`, `mcpExample=true` y `mcpLink=false` en `GET /api/capabilities`. Las pruebas ejercitan el ejemplo público, el rechazo del acceso privado, la sesión segura, la protección CSRF, el aislamiento de invitados y la persistencia tras reiniciar la web. El chat devuelve `503 AI_UNAVAILABLE` y los controles del caso siguen disponibles.

Las pruebas de protocolo con clientes sintéticos se ejecutan por separado. Chromium prueba también el panel con un anfitrión simulado. La compatibilidad con cada asistente real, su consentimiento y la revocación en su cuenta requieren una comprobación independiente.

| Artefacto | Cuándo se guarda | Contenido |
| --- | --- | --- |
| `capturas-<sha>` | PR y push a `main` con pruebas superadas | `academia.png` y `agenda.png` en `escritorio/` y `movil/` |
| `misionero-<sha>-arm64` | Solo push a `main` con pruebas superadas | `misionero-<sha>-arm64.tar.gz`, su fichero `.tar.gz.sha256` y `misionero-<sha>-arm64.id` |

La CI conserva los artefactos. La publicación de la versión y la carga en el servidor son operaciones separadas. Quien publique debe comprobar el commit revisado y conservar los tres ficheros originales, incluido el identificador de imagen que se comprobó en el contenedor.

## Validar y cargar la imagen

Antes de desplegar, comprueba la capacidad libre de CPU, memoria y disco, las redes, la copia de seguridad y su recuperación. Las plantillas limitan la web a una CPU y 384 MiB, y PostgreSQL a una CPU y 512 MiB. Son límites iniciales que se deben contrastar con el servidor y las otras aplicaciones. Detén el despliegue si falta capacidad o requiere gasto.

En el servidor ARM64, trabaja en un directorio privado nuevo con los tres ficheros. Exporta `MISIO_SHA` con los 40 caracteres del commit verificado. Contrasta las huellas con el artefacto de la ejecución aprobada. Si la etiqueta ya existe con otro identificador, detente y conserva la versión existente.

~~~bash
set -euo pipefail
[[ $MISIO_SHA =~ ^[0-9a-f]{40}$ ]]
base="misionero-$MISIO_SHA-arm64"
image="misionero:$MISIO_SHA"
expected=$(cat "$base.id")
[[ $expected =~ ^sha256:[0-9a-f]{64}$ ]]
checksum=$(sha256sum "$base.tar.gz")
[[ $checksum == "$(cat "$base.tar.gz.sha256")" ]]
if docker image inspect "$image" >/dev/null 2>&1; then
  [[ $(docker image inspect -f '{{.Id}}' "$image") == "$expected" ]]
else
  docker load --input "$base.tar.gz"
fi
[[ $(docker image inspect -f '{{.Id}}' "$image") == "$expected" ]]
[[ $(docker image inspect -f '{{.Os}}/{{.Architecture}}' "$image") == linux/arm64 ]]
[[ $(docker image inspect -f '{{ index .Config.Labels "org.opencontainers.image.revision" }}' "$image") == "$MISIO_SHA" ]]
docker run --rm --pull=never --network none --read-only --cap-drop=ALL \
  "$expected" cat deploy/db.sh > db.sh
test -s db.sh
~~~

El archivo `.id` contiene el identificador local de Docker. El SHA-256 del archivo comprimido permite comprobar la transferencia. La etiqueta de commit queda reservada a esa imagen. Coolify usa `pull_policy: never` para la web.

## Preparar el primer arranque en Coolify

1. Crea un servicio exclusivo con [la plantilla inicial](../deploy/compose.postgres.yaml), sin dominio, sin puertos publicados y con la conexión a la red compartida desactivada. Reserva una contraseña distinta por rol, aleatoria y alfanumérica de 64 caracteres. Usa la generación de Coolify y conserva los valores en privado. Reserva la de la aplicación antes de aprovisionar, aunque la primera plantilla solo use la del administrador.
2. Arranca PostgreSQL 18 y espera a que esté sano. Anota el proyecto, el volumen `pgdata` montado en `/var/lib/postgresql` y el nombre efectivo de la red interna `datos`. Comprueba que `postgres` sea su alias y que solo la base esté conectada a esa red. No conectes el proxy a `datos`.
3. Exporta `MISIO_NETWORK` con el nombre efectivo de esa red. Deja `MISIO_DATABASE` sin definir para usar `misio`. Reserva `misio_test` para la CI. Usa el archivo `db.sh` extraído de la imagen verificada. Las tareas requieren Bash y Docker y usan las imágenes locales de la web y de PostgreSQL 18.
4. Inyecta los secretos de la tabla mediante un canal privado en cada proceso. Desactiva las trazas de shell. Evita imprimir el entorno, volcar la configuración interpolada o ejecutar un fichero `.env` como código.

| Variable privada | Destino |
| --- | --- |
| `SERVICE_PASSWORD_64_ADMIN` | `POSTGRES_PASSWORD` del administrador de la base y provisión inicial |
| `SERVICE_PASSWORD_64_OWNER` | Solo provisión y migración. Conservar en el almacén privado, fuera de los servicios permanentes |
| `SERVICE_PASSWORD_64_APP` | Provisión y URL de conexión de la web con el rol `misio_app` |

El procedimiento valida el formato de las claves necesarias sin mostrar sus valores. Mantén las mismas claves al actualizar. Cambiar una variable de inicialización no rota una contraseña en un volumen existente.

### Provisión única

Solo para un clúster nuevo y exclusivo con la base vacía, ejecuta `bash db.sh provision` con las tres variables privadas. Extrae `db/provision.sql` de la imagen y lo entrega a un cliente efímero de PostgreSQL 18 mediante una carpeta temporal en memoria. El cliente recibe `PGHOST`, `PGPORT`, `PGUSER`, `PGPASSWORD`, `PGDATABASE`, `MISIO_OWNER_PASSWORD` y `MISIO_APP_PASSWORD`. Ejecuta `psql -X -v ON_ERROR_STOP=1 -f db/provision.sql`.

Conserva constancia de la finalización correcta. Si se pierde la respuesta, comprueba el estado de los dos roles y el esquema `misio` antes de actuar. Una base ya provisionada pasa directamente a la migración.

### Migración y web

1. Antes de cada versión, comprueba la compatibilidad con el esquema anterior y conserva una copia recuperable. Ejecuta `bash db.sh migrate` con la clave del propietario. El contenedor efímero usa la misma imagen, sin puertos publicados, y recibe solo `MIGRATION_DATABASE_URL` de `misio_owner` para ejecutar `node db/migrate.ts`. Detente si falla. Ambas tareas quedan fuera de los servicios supervisados por Coolify.
2. Actualiza **el mismo servicio** con [la plantilla completa](../deploy/compose.yaml). Conserva proyecto, volumen, red y contraseñas. Revisa la configuración generada antes de exponer la web. Asigna `MISIO_SHA` y un `PUBLIC_ORIGIN` HTTPS canónico sin ruta ni barra final, por ejemplo `https://demo.example`. Configura solo el dominio de `web`, con Traefik en la red exclusiva del servicio, destino HTTP interno al puerto 3000 y conservación de `Host`.
3. Comprueba que la web solo reciba `DATABASE_URL` de `misio_app` para la base, sin variables de administrador, propietario, provisión ni pruebas. La URL usa el alias privado `postgres` y credenciales aptas para URL. Para comprobar el entorno sin ver los valores, usa el identificador de la web en `WEB_CONTAINER`.

~~~bash
docker exec "$WEB_CONTAINER" node -e '
  if (!URL.canParse(process.env.DATABASE_URL)) process.exit(1)
  const db = new URL(process.env.DATABASE_URL)
  const extra = Object.keys(process.env).some(k =>
    /^(POSTGRES_|PG|SERVICE_PASSWORD_|MISIO_|MIGRATION_|TEST_|CI$)/.test(k))
  if (extra || !db.password || db.username !== "misio_app" ||
      db.hostname !== "postgres" || db.pathname !== "/misio") process.exit(1)
'
~~~

La plantilla mantiene `AI_GLOBAL_LIMIT` y `AI_PER_GUEST_LIMIT` a cero y prescinde de credenciales de IA. MCP empieza desactivado. Para el ejemplo público usa `MCP_ENABLED=true` y `MCP_CLIENTS=[]`. La vinculación requiere perfiles aprobados con `id`, `name`, `redirectUri` y `allowPropose`.

Comprueba `GET /healthz` y `GET /readyz` con respuesta 200, también desde la red interna. Verifica desde fuera el certificado, el origen, las capacidades y una decisión ficticia con una sesión nueva. Comprueba el aislamiento de una segunda sesión, la conservación de la primera tras un reinicio de la web y la salud de las demás aplicaciones. El reinicio normal conserva la base y no ejecuta las tareas administrativas.

## Reversión

Conserva la etiqueta, el identificador de imagen y la configuración anteriores. Si falla el conector, desactiva `MCP_ENABLED`. Si falla la web, retira su ruta pública y recupera el SHA anterior únicamente con un esquema compatible. Repite las comprobaciones de salud y sesión. Si el esquema es incompatible, mantén la ruta cerrada y ensaya la recuperación de la copia en un volumen aislado antes de cambiar el destino. Conserva el volumen original, las claves y los demás servicios intactos.

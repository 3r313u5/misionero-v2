# PostgreSQL 18 de MisioNero

Usar un clúster **nuevo y exclusivo** en red privada, sin publicar el puerto de PostgreSQL. La base vacía se llama `misio` en el despliegue y `misio_test` en CI. Los dos roles son propios del clúster. La aplicación no necesita extensiones, superusuario, permisos de creación ni acceso al entorno de administración.

## Provisión única

Ejecutar desde la raíz del proyecto con `psql` 18. El administrador del clúster aporta `PGHOST`, `PGPORT`, `PGDATABASE`, `PGUSER` y `PGPASSWORD` solo al proceso de provisión. Inyectar dos contraseñas aleatorias distintas en `MISIO_OWNER_PASSWORD` y `MISIO_APP_PASSWORD` desde el entorno protegido. Evitar el trazado de comandos y las URL en argumentos, registros e imágenes.

~~~sh
psql -X -v ON_ERROR_STOP=1 -f db/provision.sql
~~~

El script valida la versión y el destino. Rechaza una base con esquemas de usuario, relaciones en `public` o roles preexistentes con esos nombres. La transacción crea `misio_owner` como dueño del esquema `misio` y `misio_app` con conexión y uso del esquema. La migración concede a la aplicación las operaciones que necesita sobre sus tablas. La provisión no se repite al actualizar el servicio.

## Migración y aplicación

Usar URL `postgresql` con usuario, contraseña codificada para URL, host privado y nombre de base explícitos. Incluir el puerto de PostgreSQL del entorno. Para TLS verificado se admite `?sslmode=verify-full` con una CA de confianza. Sin parámetros, el transporte presupone la red privada aislada y no activa TLS.

1. En un proceso efímero de la misma imagen, pasar únicamente `MIGRATION_DATABASE_URL` de `misio_owner` para la base. La imagen necesita `db/001.sql`, `db/migrate.ts`, `src/store` y `src/contracts` junto con `pg`. Ejecutar `node db/migrate.ts` y exigir código de salida cero. La migración es transaccional, repetible y serializada. Una versión desconocida detiene el arranque.
2. En un proceso separado, entregar a la web solo `DATABASE_URL` de `misio_app` para la base. Mantener fuera las credenciales de administración y migración, incluidas las variables de pruebas. Crear el pool con `createPool(url)`, ejecutar `await ready(pool)` y `await purge(pool)` y obtener el almacén con `createStore(pool)`.
3. Iniciar una sola tarea con `const stopPurge = startPurge(pool, onError)`. El aviso de fallo no contiene argumentos. La comprobación de disponibilidad es `await ready(pool)`. Al cerrar, dejar de aceptar peticiones, esperar a las que estén en curso y ejecutar `await stopPurge()` y `await pool.end()`.

La aplicación usa hasta ocho conexiones y la migración hasta dos. La espera de conexión está limitada a tres segundos, la de bloqueo a dos y cada sentencia o transacción inactiva a cinco. El cliente limita cada consulta a siete segundos y retira conexiones ociosas tras treinta. No reintentar a ciegas una confirmación si se desconoce su resultado.

## Vigencia y concurrencia

- La web pasa como `guestId` la huella de la cookie. El proveedor OAuth entrega claves diferenciadas por uso, documentos sin secretos en claro y `guestId` y `grantId` en la raíz cuando existen. El almacén calcula SHA-256 sobre la clave completa. El consumo de un código es un único `DELETE ... RETURNING`.
- El orden de bloqueo es invitado, permiso si procede y fila de caso. El reloj de PostgreSQL se consulta después de la espera. El dominio valida la versión, la opción y la acción dentro de la transacción. Esa terna, junto con invitado y escenario, identifica la decisión persistida. Solo cabe una por hilo y repetirla no añade filas. MCP no consulta la columna de mensajes.
- Las sesiones tienen un máximo de 24 horas desde el alta. El acceso vence aunque el mantenimiento se retrase. La purga del arranque y la de cada minuto eliminan sesiones, casos, permisos, documentos asociados, documentos sin titular caducados y contadores de días anteriores. Los permisos revocados se conservan inactivos hasta su vencimiento y sus documentos se eliminan al desconectar. Son borrados lógicos de filas de PostgreSQL. La retención de copias de seguridad y WAL debe gestionarse aparte.
- Cada reserva de IA consume en la misma transacción una unidad individual y otra global. El contador diario UTC es anónimo y permanece hasta el cambio de día aunque la sesión expire. La llamada al proveedor ocurre fuera de la transacción.

## CI Linux

Usar Node 24 y PostgreSQL 18 temporales. Provisionar `misio_test` como se indica arriba. Se puede migrar primero con la imagen. Antes de abrir la web, reservar la base sin datos a esta suite y proporcionar `TEST_DATABASE_URL` de `misio_app` y `TEST_MIGRATION_DATABASE_URL` de `misio_owner` en el mismo host y puerto.

~~~sh
node --test test/store/*.test.ts
~~~

En Linux con `CI=true`, si falta una URL se produce un fallo. Fuera de CI y sin las dos variables configuradas, las pruebas locales funcionan sin conectar. En Windows se omite siempre la suite SQL. La suite de Linux aplica la migración también en paralelo, prueba ambos roles, fuerza bloqueos reales y recrea el pool y el servicio para verificar la persistencia. Retira los datos de prueba y conserva roles y esquema para verificar después la imagen.

# Servicio HTTP

El punto de entrada es `node src/server.ts` en Node 24. La imagen necesita `src/`, `public/` y las dependencias de ejecución. El servicio escucha en `0.0.0.0` dentro de la red privada. El proxy termina HTTPS, conserva la cabecera `Host` externa y es la única entrada desde Internet. La aplicación no confía en `X-Forwarded-*`. Evitar registrar las cabeceras, los cuerpos y las cadenas de consulta en el proxy.

| Variable | Uso |
| --- | --- |
| `PUBLIC_ORIGIN` | Origen HTTPS canónico sin ruta ni barra final, por ejemplo `https://misio.example` |
| `PORT` | Puerto interno entre 1 y 65535, por defecto 3000 |
| `DATABASE_URL` | Base aislada y rol de aplicación `misio_app` |
| `MCP_ENABLED` | Solo el valor `true` permite montar el ejemplo público en `/mcp/example` |
| `MCP_CLIENTS` | Matriz JSON de perfiles con `id`, `name`, `redirectUri` y `allowPropose` opcional. El vínculo privado en `/mcp` requiere al menos un perfil válido. Sin registro dinámico |
| `AI_WORKERS_FREE` | Solo se puede poner a `true` tras comprobar el plan gratuito y la ausencia de sobrecostes |
| `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN` | Configuración exclusiva del adaptador, solo en el servidor |
| `AI_GLOBAL_LIMIT`, `AI_PER_GUEST_LIMIT` | Peticiones por día UTC y por visitante en sus 24 horas. Por defecto 0, con topes respectivos de 100 y 12. Ambos deben ser enteros positivos para habilitar la IA |

El propietario provisiona y migra la base por separado. El servidor comprueba la base, ejecuta la primera depuración y programa las siguientes mediante el almacén. Al recibir `SIGTERM` o `SIGINT` deja de aceptar peticiones, da hasta 25 segundos a las conexiones abiertas, detiene la depuración y cierra el pool.

## Comprobaciones y capacidades

- `GET /healthz` devuelve 200 con `{"ok":true}` si el proceso responde. `GET /readyz` comprueba la base y devuelve 200 o 503 con `ok` booleano. Ambas aceptan el host interno y funcionan sin IA.
- `GET /api/capabilities` devuelve `{"ai":false,"mcpExample":false,"mcpLink":false}` por defecto. Los tres booleanos indican la configuración efectiva del adaptador y de las rutas. No predicen la cuota ni acreditan la compatibilidad con una cuenta del asistente. La consulta no abre sesión. La desconexión sigue disponible aunque se desactive MCP.
- En CI se puede activar MCP con perfiles ficticios y dejar desactivada la IA. Los tests de `test/web/` usan HTTP en memoria, sin puertos ni proveedores en vivo.

## Sesión y API

Rigen las [rutas y los cuerpos de los contratos](../../docs/contratos.md). Todas las escrituras exigen el origen de la web. Cada POST usa JSON y admite hasta 12 KiB sin compresión. Salvo al abrir o recuperar la sesión, las escrituras requieren también `X-CSRF-Token`.

La cookie `__Host-misio` contiene 32 bytes aleatorios. Es Secure, HttpOnly y SameSite=Lax, con ruta raíz y sin dominio. Solo su huella llega al almacén. Recuperar una sesión vigente mantiene la caducidad original. Entrar desde un asistente en el mismo navegador mediante `/?scenario=academia` o `/?scenario=agenda` elige el hilo. El enlace por sí solo no autoriza el acceso ni ejecuta una acción.

El dominio valida la vigencia y los permisos dentro de la transacción de cada operación. La clave de idempotencia de la decisión es la combinación de versión, opción y acción dentro del caso del invitado. La respuesta de lectura o escritura contiene como máximo los 20 últimos mensajes del hilo.

Para el proceso único, cada minuto se admiten hasta 1200 peticiones de API, 60 sesiones nuevas, 90 operaciones privadas por sesión y 12 peticiones de chat por sesión. La saturación HTTP devuelve 429 con `RATE_LIMITED` y `Retry-After`. La cuota del adaptador usa `AI_QUOTA`. Los fallos inesperados devuelven 500 con `INTERNAL_ERROR` sin exponer datos internos. El servidor aplica 10 segundos a las cabeceras, 15 a la recepción completa, 30 de inactividad y 5 entre peticiones de una misma conexión.

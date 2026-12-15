# Contratos de MisioNero v2

## Composición

Un contenedor, un proceso Node 24 y PostgreSQL 18. El servidor usa TypeScript ESM de sintaxis borrable con rutas `.ts` explícitas. Los tipos compartidos, constantes y `DomainError` se importan de `../contracts/index.ts`. Importar los tipos con `import type`.

El dominio solo importa sus propios módulos y los contratos. La aplicación síncrona conserva en un único proceso la identidad y la decisión transaccional. Añadir un flujo de automatización exigiría transportar ambos entre servicios. El único acceso al modelo web pasa por el adaptador `Ai`.

| Responsable | Exportación desde `src/` | Contrato |
| --- | --- | --- |
| Base | `store/index.ts` | `createPool(url: string): Pool` y `createStore(pool: Pool): Store` con `Pool` de `pg` |
| IA | `ai/index.ts` | `createAi(env: NodeJS.ProcessEnv): Ai \| undefined` |
| Dominio | `domain/index.ts` | `createService({store, ai?, budget?, now?, policy?}): Service`. Reloj opcional `() => number`, por defecto `Date.now` |
| Web | `web/index.ts` | `createApp({service, oauth, origin}): Express`. Recibe `Service`, `OAuthStore` y origen externo HTTPS sin barra final |
| MCP | `mcp/index.ts` | `mountMcp(app: Express, deps: McpDeps): void`. Tipo `McpDeps` exportado por el paquete MCP con la definición de este apartado |
| Arranque | `server.ts` | Crea el pool de aplicación, compone el servicio y monta la web. Solo este punto de entrada abre el puerto |

La migración se ejecuta por separado mediante `node db/migrate.ts`, con `MIGRATION_DATABASE_URL` del propietario `misio_owner` y `migrate(pool): Promise<void>`. El servicio usa `DATABASE_URL` de `misio_app`. `store/index.ts` también exporta `ready(pool): Promise<void>`, `purge(pool): Promise<void>` y `startPurge(pool, onError: () => void): () => Promise<void>`. La caducidad se comprueba en cada acceso, con independencia de la purga física.

El servidor recibe `PUBLIC_ORIGIN` con el origen canónico HTTPS. `GET /healthz` indica si el proceso está activo y `GET /readyz` comprueba la base. Ninguna de las dos rutas consulta al modelo.

`createApp` monta el panel y el servidor MCP con estos argumentos de Express 5. Ni el constructor ni la importación de módulos abren un puerto o consultan un proveedor.

~~~ts
import type { Request } from 'express'
import type { Access, Mcp, OAuthStore } from '../contracts/index.ts'

export interface McpDeps {
  origin: string
  mcp: Mcp
  access: Access
  oauth: OAuthStore
  guestId(req: Request): Promise<string>
  checkCsrf(req: Request): void
}
~~~

`guestId` resuelve la cookie en el servidor y comprueba la sesión. `checkCsrf` lanza `DomainError('FORBIDDEN')` si falla la comprobación de origen y token de la web. El proveedor OAuth valida y vincula su propia solicitud de consentimiento. MCP recibe exclusivamente `service.mcp`, `service.access` y `store.oauth`. No recibe `web`, el adaptador de IA ni el pool.

## Web

JSON del mismo origen con `Cache-Control: no-store`. El escenario en la ruta es `academia` o `agenda`. `POST /api/session` crea o recupera la sesión desde una cookie aleatoria HttpOnly, Secure y SameSite. Verificar el origen incluso en la creación. El resto de escrituras exige también la cabecera `X-CSRF-Token` con el valor `csrf`. El identificador interno de invitado es la huella SHA-256 en base64url, de 43 caracteres. Nunca viaja como parámetro de la UI.

| Método y ruta | Cuerpo | Respuesta correcta |
| --- | --- | --- |
| POST `/api/session` | `{}` | `{expiresAt, csrf}` |
| GET `/api/cases/:scenario` | — | `Thread` |
| POST `/api/cases/:scenario/chat` | `ChatInput` | `Thread` |
| POST `/api/cases/:scenario/propose` | `Proposal` | `Thread` |
| POST `/api/cases/:scenario/decide` | `Decision` | `Thread` |
| GET `/api/grants` | — | `{grants: GrantView[]}` |
| DELETE `/api/grants/:id` | — | 204 sin cuerpo |

Todas las respuestas con cuerpo usan 200 en caso de éxito. Los errores siguen `{"error":{"code":"VERSION_CONFLICT"}}` y `errorStatus`. Abrir `/?scenario=academia` o `/?scenario=agenda` lleva al caso de la sesión actual, sin credenciales ni acciones automáticas. Revisar siempre la propuesta vigente. Una sola carga por hilo activo, como máximo los últimos 20 mensajes ordenados de antiguo a reciente. Actualizar con la respuesta de escritura, al volver desde el panel, por petición explícita o para recuperar un conflicto. Descartar respuestas obsoletas sin sondeos ocultos.

**Los controles de caso funcionan sin IA.** Leer las opciones, corregir mediante `propose` y decidir mediante `decide` no genera mensajes ni consume cuota. El chat requiere consentimiento previo al tratamiento externo. Solo una respuesta válida del adaptador añade el par de mensajes al hilo de la web. Mostrar texto como texto plano. Nunca interpretar mensajes como instrucciones de registro.

| HTTP | Código del dominio | Efecto para la web |
| --- | --- | --- |
| 400 | `INVALID_INPUT` | Corregir campos, límites, consentimiento o escenario |
| 401 | `SESSION_EXPIRED` | Descartar el estado local de esa sesión antes de iniciar otra |
| 403 | `FORBIDDEN` | Detener la operación por falta de autorización |
| 404 | `NOT_FOUND` | Recurso inexistente |
| 409 | `VERSION_CONFLICT` | Mostrar la propuesta actual y pedir una nueva revisión |
| 409 | `ALREADY_DECIDED` | Consultar la decisión registrada |
| 409 | `OPTION_UNAVAILABLE` | Recuperar las opciones que aún cumplen las reglas |
| 429 | `AI_QUOTA` | Indicar que se ha agotado la cuota del chat |
| 503 | `AI_UNAVAILABLE` | Indicar que el chat está desactivado o no ha podido responder |

Ante 409 no repetir una confirmación con una versión nueva de forma automática. Una repetición tras una respuesta perdida debe conservar la terna original. Los códigos de OAuth y los errores de transporte del SDK se gestionan en el adaptador correspondiente.

## Persistencia y adaptadores

`Store.withCase(key, run)` es una transacción de un único hilo. Resolver `{guestId, scenario}` para web o `{grantId}` para MCP. Tomar bloqueos compatibles con revocación y decisiones simultáneas, incluso para la primera escritura. Resolver el titular y el caso desde el permiso, comprobar vigencia tras el bloqueo, leer el estado y entregar `Snapshot` con hora actual en milisegundos. Para web, `grant: null` y solo los últimos `MAX_MESSAGES` mensajes. Para MCP, el permiso y `messages: []` sin consultar historial. `state: null` indica caso nuevo. Una sesión ausente o caducada da `SESSION_EXPIRED` y un permiso inválido da `FORBIDDEN`.

El callback de dominio es síncrono. Solo guardar `state` y añadir `append` si vienen en la mutación. Devolver `result` tras confirmar, revertir ante error. El estado incluye la única decisión y su efecto ficticio. Ningún escritor adicional ejecuta reservas. Conservar como máximo 20 mensajes por hilo y depurar invitados y datos vinculados a las 24 horas. No renovar la caducidad al leer ni al escribir.

`reserveAi` consume una unidad antes de llamar al proveedor. Comprobar sesión y ambos límites en una transacción, global por día UTC y por invitado durante sus 24 horas. Si falla cualquiera no incrementar ninguno y lanzar `AI_QUOTA`. Las llamadas fallidas también consumen. El servidor inyecta `budget: {global, perGuest}` a partir de `AI_GLOBAL_LIMIT` y `AI_PER_GUEST_LIMIT`, ambos a cero por defecto. Sin dos límites positivos y adaptador configurado, la IA permanece desactivada. Son límites de peticiones. La configuración del proveedor debe mantener desactivada cualquier vía de sobrecoste.

`Ai.interpret` recibe solo el último texto consentido y la vista del caso. Devuelve una corrección incremental o `null` y su respuesta breve. El adaptador lanza `AI_QUOTA` o `AI_UNAVAILABLE` ante errores, sin respuestas simuladas. El dominio valida la versión antes de consumir cuota, libera la transacción para la llamada y vuelve a comprobar sesión, versión y decisión bajo bloqueo antes de guardar. Si el caso cambió o caducó durante la espera, se descarta la respuesta completa.

`Store.addGrant` inserta una concesión nueva de una sesión activa sin sobrescribir otra. `getGrant` solo resuelve permisos de sesiones vigentes. `listGrants` y `revokeGrant` comprueban titular y sesión. La desconexión es idempotente y nunca revoca permisos de terceros. `Store.oauth` guarda documentos JSON por clave con caducidad en milisegundos. Usar espacios de nombres separados y huellas de secretos para las claves. `get` y `take` devuelven `null` si falta o ha caducado la fila.

## Canales y permisos

El proveedor OAuth del SDK enlaza exclusivamente el caso elegido en la web. Tras el consentimiento llama a `access.authorize(guestId, {id, clientId, scenario, scopes})` con identificador aleatorio nuevo generado en el servidor. El mínimo es `case:read` y se puede añadir `case:propose`. Resolver cada credencial con `access.resolve(grantId)` y validar cliente, audiencia, caducidad y alcance del token. Las herramientas obtienen el permiso del contexto validado. Nunca aceptan una concesión o un invitado por argumento. Emitir solo los permisos concedidos, sin ampliarlos en renovaciones.

MCP vía Streamable HTTP en `/mcp`, con el proveedor OAuth de `@modelcontextprotocol/sdk` y el panel con `@modelcontextprotocol/ext-apps`. `mcp.read(grantId)` devuelve `CaseView` y `mcp.propose(grantId, proposal)` la vista actualizada. Cada llamada comprueba el permiso dentro de la transacción, aunque el transporte ya haya validado el token. Sin permiso solo existe el ejemplo público `mcp.example(scenario)` de solo lectura y sin sesión. No convertir una operación privada fallida en acceso público. Ofrecer texto equivalente y enlace a la web si el panel no se renderiza. La autorización del SDK y la compatibilidad de cada cliente se verifican por separado.

## Reglas compartidas

Cada invitado dispone de un hilo por escenario. Versión inicial 1, `source: "initial"` y `decision: null`. Cada cambio efectivo incrementa la versión. Una decisión terminal conserva la versión mostrada. La confirmación o el descarte de una opción se repite sin efecto solo con la misma terna de versión, opción y acción. Mostrar las opciones para revisión y bloquear cambios tras la decisión.

- Academia empieza con preferencia por el jueves, lleno con 6 de 6. El viernes tiene 4 de 6. `day` establece la preferencia y `capacity` modifica solo el aforo del jueves, 6 o 7. Las opciones disponibles usan los identificadores `jueves` y `viernes`.
- Agenda empieza con 3 huecos de 45 minutos, de 09:00 a 20:00, sin días excluidos. Entre 1 y 5 huecos, duraciones de 15 a 120 minutos en múltiplos de 15. Horas `HH:mm` de 00:00 a 23:59, inicio anterior al fin. Días en minúsculas con tilde, de lunes a domingo. `excludeDays` añade y `includeDays` retira exclusiones. Una opción `plan` reúne todos los huecos o se devuelve una lista vacía.
- Cada `change` incluye su `scenario` y al menos una corrección. No se admiten campos extra. El chat envía `{"version":1,"text":"Excluye el sábado","consent":true}` con un máximo de 1000 caracteres por mensaje. La IA devuelve por ejemplo `{"change":{"scenario":"agenda","excludeDays":["sábado"]},"reply":"He tenido en cuenta que el sábado no te viene bien."}`. Si necesita aclaración devuelve `change: null`. Nunca asigna opciones, efectos ni decisiones.
- Una propuesta de la web o MCP puede ser `{"version":1,"change":{"scenario":"academia","capacity":7}}`. Solo la web envía `{"version":2,"optionId":"jueves","action":"confirm"}` o usa `"discard"` para descartar. La UI presenta los datos calculados en `case.options` y la decisión estructurada como fuente de verdad.

La vista contiene `scenario`, `version`, `source`, `rules`, `options`, `roles` y `decision`. La web devuelve la vista en el campo `case` de `Thread` y el historial acotado en `messages`. MCP recibe únicamente la vista. Al confirmar una clase, la ocupación que se muestra incluye una plaza adicional en la opción elegida y permanece estable al volver a leer. Al descartar se conserva la ocupación anterior. Confirmar la agenda registra el plan completo en el caso ficticio. Ninguna acción escribe en un calendario externo.

Las clases duran de 18:00 a 19:00. La agenda busca como máximo un hueco al día en una semana ficticia a partir del jueves. Por ejemplo, tras excluir el sábado en la versión 1 y enviar la corrección siguiente, la versión 3 sigue excluyendo el sábado.

~~~json
{"version":2,"change":{"scenario":"agenda","end":"18:00"}}
~~~

La opción `plan` devuelta en `case.options[0]` queda así.

~~~json
{
  "id": "plan",
  "label": "3 huecos de 45 minutos",
  "slots": [
    {"day":"viernes","start":"17:00","end":"17:45"},
    {"day":"domingo","start":"09:00","end":"09:45"},
    {"day":"lunes","start":"15:00","end":"15:45"}
  ]
}
~~~

## Roles y pruebas en proceso

`createService` acepta `policy` con los roles que se desee ajustar. Recepción limita el texto de 1 a 1000 caracteres. Planificación limita el máximo de huecos entre 3 y 5. Revisión limita el aforo del jueves a 6 o 7. El valor por defecto es el superior en cada caso. Registro conserva siempre el requisito de decisión explícita en la web. `roles[].detail` explica la regla y el efecto observado.

Desde un fichero en `test/` se puede probar el cableado sin base, credenciales, modelo ni puerto abierto.

~~~ts
import { createService } from '../src/domain/index.ts'
import { createMemoryStore } from './domain/memory.ts'

const now = () => Date.UTC(2026, 11, 15, 10)
const { store } = createMemoryStore(now)
const service = createService({ store, now, policy: { planificacion: { maxCount: 4 } } })
await service.web.createGuest('ejemplo')
const thread = await service.web.read('ejemplo', 'agenda')
~~~

Para comprobar la composición HTTP se puede inyectar el mismo `service`, `oauth: store.oauth` y un origen de prueba en `createApp` sin invocar `listen`. El doble serializa en memoria cada mutación síncrona y sirve para ensayar intercalados controlados. La durabilidad, el bloqueo de filas y la migración requieren comprobaciones independientes en PostgreSQL.

Ejecutar `node --test "test/domain/**/*.test.ts"` con Node 24. La comprobación de tipos con `npm run typecheck` requiere las dependencias de desarrollo.

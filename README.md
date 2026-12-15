# MisioNero

**[Probar la demo](https://misionero.51.170.62.89.sslip.io/)** · [Academia](https://misionero.51.170.62.89.sslip.io/?scenario=academia) · [Agenda](https://misionero.51.170.62.89.sslip.io/?scenario=agenda)

La clase del jueves está llena y alguien más quiere entrar. O necesitas tres huecos para preparar una presentación y el sábado ya no te viene bien. En la web de MisioNero puedes cambiar las condiciones, comparar las opciones y decidir. Solo tú puedes confirmar o descartar la propuesta que tienes delante.

> **Vista previa técnica.** Ambos casos usan datos ficticios. El chat de texto de la web está desactivado. Puedes probar los controles manuales y consultar los ejemplos públicos de solo lectura mediante MCP. El panel se ha probado con un anfitrión simulado. La conexión y el panel siguen sin comprobarse en cuentas reales de Claude y ChatGPT.

## Una tarde en la academia

En la demo, pulsa **Ajustar**, cambia las plazas del jueves de 6 a 7 y pulsa **Aplicar cambios**. Verás una plaza libre. Para ocuparla, elige el jueves, pulsa **Revisar y decidir** y después **Confirmar reserva**.

La tabla describe el recorrido previsto con un asistente compatible, pendiente de validación en cuentas reales.

| Paso | Qué haces | Qué ocurre |
| --- | --- | --- |
| 1 | Abres **Academia** en la web | Empieza una sesión de invitado de 24 horas. El jueves aparece lleno, con 6 de 6 plazas, y la web ofrece el viernes, con 4 de 6 |
| 2 | Añades el conector en tu asistente. En el navegador eliges Academia y concedes lectura y propuestas | El asistente recibe la ficha estructurada de ese caso y nada más |
| 3 | Le pides que amplíe el jueves a siete plazas | El panel, o su texto equivalente, muestra la versión 2 con el jueves disponible y 6 de 7 plazas ocupadas. Aún no hay ninguna reserva |
| 4 | Abres el enlace que acompaña al resultado | Vuelves a la web en el navegador de tu sesión y revisas la versión vigente, con el origen «Asistente» |
| 5 | Eliges el jueves y pulsas **Confirmar reserva** | Queda una reserva ficticia y el jueves pasa a 7 de 7 en la web y en el panel. Repetir la confirmación no crea otra |
| 6 | En **Usar mi asistente** pulsas **Revocar acceso** | La siguiente consulta del asistente con ese permiso se rechaza |

## Y en tu agenda

Preparas una presentación y buscas tres huecos de 45 minutos, uno por día. En **Ajustar**, excluye el sábado y aplica los cambios. Vuelve a **Ajustar** y fija las 18:00 en **Hasta**. La versión 3 conserva las dos correcciones y propone el viernes de 17:00 a 17:45, el domingo de 09:00 a 09:45 y el lunes de 15:00 a 15:45. Confirmas o descartas el plan completo y ningún calendario real cambia.

## Dos vías hacia el mismo caso

**La web de MisioNero.** El chat, desactivado en la demo, está diseñado para interpretar correcciones y explicar las opciones. Cada mensaje exige marcar el consentimiento para enviarlo, con los datos del caso, a Cloudflare Workers AI. El modelo solo puede sugerir una corrección incremental, que el dominio valida antes de aplicarla. Si la IA está apagada o se agota su cuota, la web lo indica y los controles siguen disponibles. Nunca se simula una respuesta.

**El asistente que ya usas.** El conector ofrece un panel interactivo para clientes compatibles con MCP Apps y un texto equivalente con un enlace a la web. El siguiente flujo requiere que el cliente admita la vinculación del caso.

- **Qué ganas.** No cambias de herramienta para consultar el caso o proponer un ajuste, y el resultado queda en el mismo caso que revisas en la web.
- **Qué ve.** Solo el caso que eliges en el navegador, con sus reglas, opciones, versión y decisión. No ve el historial del chat web, el otro escenario ni identificadores de sesión. El permiso mínimo es de lectura y proponer exige marcarlo aparte. Ningún permiso permite confirmar.
- **Cómo se revoca.** En la web, **Usar mi asistente** muestra los permisos de la sesión, cada uno con su botón **Revocar acceso**. Desde ese momento la credencial anterior deja de servir. Lo que el asistente ya recibió queda sujeto a las condiciones de tu cuenta.
- **Tu suscripción no viaja.** El modelo del asistente trabaja con tu cuenta y su cuota, dentro de su interfaz. MisioNero recibe peticiones estructuradas y no hace otra llamada al modelo de la web. La IA de la web tiene su propio proveedor y sus propios límites, y tu suscripción no la sustituye ni se traslada a ella.

El conector tiene dos rutas, desactivadas mientras el servidor no active `MCP_ENABLED`. `/mcp/example` es un ejemplo público de solo lectura, sin sesión ni autorización. `/mcp` vincula un caso mediante OAuth y solo admite los perfiles de cliente autorizados en `MCP_CLIENTS`. Sin perfiles no hay vinculación. La configuración y las pruebas de cada asistente están en [Conectores](docs/conectores.md).

## Lo que MisioNero no hace

- **No actúa fuera de la demostración.** No escribe en calendarios, no envía mensajes y no realiza cobros. La reserva es un dato ficticio dentro del caso.
- **No dura más de 24 horas.** La sesión caduca 24 horas después de abrirse y usarla no la renueva. Con ella vencen su caso, sus mensajes y sus permisos.
- **No pide secretos.** El chat no solicita contraseñas, claves ni códigos, y ninguna clave de servicio llega al navegador.
- **No usa datos reales.** Solo existen los escenarios de academia y agenda, sin importar conversaciones ni memoria personal.

## Permisos y conversación, por separado

La conversación pertenece al hilo web del invitado y guarda como máximo sus 20 últimos mensajes. Los permisos son concesiones sobre un solo caso, de lectura o de propuesta, y el servidor los comprueba dentro de cada transacción aunque el transporte ya haya validado la credencial. El conector nunca lee mensajes y la IA solo recibe el último texto consentido y la ficha del caso. Ningún texto se interpreta como orden de registro y ningún modelo obtiene permiso para decidir.

## Idempotencia

Cada propuesta viaja con la versión que tenías delante. Si el caso cambió mientras tanto, se rechaza con `VERSION_CONFLICT` y la web muestra la propuesta vigente sin reintentar por su cuenta. Si la misma propuesta llega a la vez desde el panel y desde la web, se aplica una y la otra recibe ese conflicto. Una decisión queda identificada por la terna de versión, opción y acción dentro del caso. Repetirla tras una respuesta perdida devuelve el mismo resultado sin escribir nada nuevo. Si llegan a la vez dos decisiones distintas, se guarda una y la otra recibe `ALREADY_DECIDED`. La ocupación se calcula a partir de esa única decisión, sin contadores aparte, de modo que no pueden aparecer dos reservas.

## Arquitectura

```text
Navegador ── /api ───────────────┐
                                 ├── proceso Node 24 ── dominio ── almacén ── PostgreSQL 18
Asistente ── /mcp, /mcp/example ─┘                         │
                                                           └── adaptador de IA ── Workers AI
```

Un único proceso Node 24, en un contenedor Linux ARM64, sirve la web, la API y el conector. PostgreSQL 18 usa un clúster exclusivo en red privada con dos roles, uno que migra y otro que opera. El proxy termina HTTPS y es la única entrada. El dominio no conoce Express, PostgreSQL ni el proveedor de IA, y el almacén es el único escritor.

| Pieza | Código | Guía |
| --- | --- | --- |
| Contratos y reglas compartidas | `src/contracts`, `src/domain` | [Contratos](docs/contratos.md) |
| Almacén y esquema | `src/store`, `db/` | [PostgreSQL 18](db/README.md) |
| Chat web y evaluación en castellano | `src/ai`, `eval/` | [IA del chat web](docs/ia.md) |
| Servicio HTTP e interfaz | `src/web`, `public/` | [Servicio HTTP](src/web/README.md) |
| Conector y panel | `src/mcp` | [Conectores](docs/conectores.md) |
| Imagen y entrega | `Dockerfile`, `deploy/`, `.github/workflows/` | [Entrega en Linux ARM64](docs/despliegue.md) |

El porqué de cada pieza está en [Diseño](docs/diseno.md).

## Decisiones que se pueden comprobar

| Decisión | Evidencia |
| --- | --- |
| Toda escritura pasa por una transacción que bloquea invitado, permiso y caso en ese orden | `test/store/postgres.test.ts`, con PostgreSQL 18 real en CI Linux |
| La IA responde fuera de la transacción y su resultado se descarta si el caso cambió durante la espera | `test/domain/ai.test.ts` |
| La decisión es idempotente por versión, opción y acción, y la ocupación se deriva de ella | `test/domain/cases.test.ts`, `test/store/postgres.test.ts` |
| Los permisos se limitan a un caso, se comprueban en cada operación y no dan acceso a mensajes | `test/domain/access.test.ts`, `test/web/http.test.ts`, `test/mcp/oauth.test.ts` |
| La caducidad de 24 horas se comprueba en cada acceso, con independencia de la purga | `test/domain/access.test.ts`, `test/store/postgres.test.ts` |
| La IA exige un interruptor explícito, credenciales y dos límites positivos, que valen cero por defecto | `test/ai/adapter.test.ts`, `test/web/http.test.ts` |
| La web hace una lectura por hilo, con un máximo de 20 mensajes y sin sondeos | `test/web/http.test.ts` |

## Pruébalo sin arrancar el servicio

Hace falta Node 24. Las reglas del dominio y los dos canales sobre un almacén en memoria no necesitan instalar nada.

```sh
node --test "test/domain/**/*.test.ts"
```

Con acceso al registro de npm se instalan las versiones fijadas en `package-lock.json` y se ejecutan el resto de pruebas en proceso y la comprobación de tipos.

```sh
npm ci
npm test
npm run typecheck
```

Estas pruebas usan dobles en memoria, sin credenciales, red ni proveedores reales. Fuera de CI, la suite de PostgreSQL se omite si faltan sus dos URL, y en Windows se omite siempre. En Linux con `CI=true` esa suite exige una base temporal y las pruebas MCP abren además un puerto de bucle local. Las pruebas de navegador, de la imagen y de PostgreSQL real forman parte del flujo ARM64 descrito en [Entrega en Linux ARM64](docs/despliegue.md).

Para levantar el servicio completo hacen falta PostgreSQL 18 aprovisionado con sus dos roles, la migración aplicada, un origen HTTPS y un proxy que conserve la cabecera `Host`. El orden está en [PostgreSQL 18](db/README.md) y [Entrega en Linux ARM64](docs/despliegue.md). La evaluación voluntaria del chat con el modelo real se describe en [IA del chat web](docs/ia.md).

## Estado

| Parte | Situación |
| --- | --- |
| Web | Demo publicada con dos casos ficticios. Se han comprobado el cambio de aforo del jueves y los límites de la sesión de invitado de 24 horas |
| Chat de texto | Desactivado en la demo. Falta medir su calidad con un modelo real según el criterio de [IA del chat web](docs/ia.md) |
| Protocolo MCP | Se han comprobado la lectura de ambos ejemplos públicos, el recurso del panel y la exigencia de autorización para acceder a un caso de la sesión |
| Panel | Probado con un anfitrión simulado. La vinculación y el panel están pendientes de prueba en cuentas reales de Claude y de ChatGPT |
| [Pruebas en ARM64](.github/workflows/arm64.yml) | 123 pruebas ejecutadas sin omisiones, incluidas 31 en navegador. El detalle está en la [versión y sus comprobaciones](https://github.com/3r313u5/misionero-v2/releases/tag/v0.1.0-preview.1) |

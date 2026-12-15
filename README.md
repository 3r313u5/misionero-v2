# MisioNero

**Un caso, dos formas de conversar y una sola decisión, que siempre es tuya.**

La clase del jueves está llena y alguien más quiere entrar. O necesitas tres huecos para preparar una presentación y cada vez que lo explicas cambias un detalle. MisioNero atiende ese tipo de caso desde dos sitios. Puedes contarlo en castellano en su web o pedírselo al asistente que ya usas, como Claude o ChatGPT. Los dos canales leen el mismo caso con la misma versión y ninguno reserva nada sin ti. La confirmación es un botón de la web, ligado a la propuesta exacta que tienes delante.

> **Vista previa.** Los controles manuales del caso funcionan sin IA. La IA del chat web viene apagada de partida. Quedan pendientes la validación de calidad con un modelo real y la validación del conector en cada asistente, por separado. Los datos son ficticios y ninguna acción sale de la demostración.

## Una tarde en la academia

La academia es ficticia y siempre parte del mismo estado. Quien coordina las clases tiene el grupo del jueves completo y una persona más que quiere entrar.

| Paso | Qué haces | Qué ocurre |
| --- | --- | --- |
| 1 | Abres **Academia** en la web | Empieza una sesión de invitado de 24 horas. El jueves aparece lleno, con 6 de 6 plazas, y la web ofrece el viernes, con 4 de 6 |
| 2 | Añades el conector en tu asistente. En el navegador eliges Academia y concedes lectura y propuestas | El asistente recibe la ficha estructurada de ese caso y nada más |
| 3 | Le pides que amplíe el jueves a siete plazas | El panel, o su texto equivalente, muestra la versión 2 con el jueves disponible y 6 de 7 plazas ocupadas. Aún no hay ninguna reserva |
| 4 | Abres el enlace que acompaña al resultado | Vuelves a la web en el navegador de tu sesión y revisas la versión vigente, con el origen «Asistente» |
| 5 | Eliges el jueves y pulsas **Confirmar reserva** | Queda una reserva ficticia y el jueves pasa a 7 de 7 en la web y en el panel. Repetir la confirmación no crea otra |
| 6 | En **Usar mi asistente** pulsas **Revocar acceso** | La siguiente consulta del asistente con ese permiso se rechaza |

Sin asistente, los pasos 2 y 3 se hacen en la propia web con **Ajustar condiciones** o, si la IA está activa, escribiendo «¿Y si ampliamos el jueves a 7 plazas?».

## Y en tu agenda

Preparas una presentación y buscas tres huecos de 45 minutos, uno por día. Desde el chat o desde los controles excluyes el sábado y después pides terminar antes de las 18:00. La versión 3 conserva las dos correcciones y propone el viernes de 17:00 a 17:45, el domingo de 09:00 a 09:45 y el lunes de 15:00 a 15:45. Confirmas o descartas el plan completo y ningún calendario real cambia.

## Dos vías hacia el mismo caso

**La web de MisioNero.** Escribes con tus palabras y la IA pregunta lo que falta, interpreta correcciones y explica las opciones. Cada mensaje exige marcar el consentimiento para enviarlo, con los datos del caso, a Cloudflare Workers AI. El modelo solo puede sugerir una corrección incremental, que el dominio valida antes de aplicarla. Si la IA está apagada o se agota su cuota, la web lo indica y los controles siguen disponibles. Nunca se simula una respuesta.

**El asistente que ya usas.** Trabajas desde tu conversación, con el modelo y la interfaz de tu asistente. Si el cliente admite MCP Apps ves un panel interactivo y, si no, un texto equivalente con un enlace a la web.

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
| Reglas, controles manuales y decisión única | Implementados, con pruebas en memoria y en PostgreSQL |
| Chat web | Implementado y apagado de partida. Falta medir su calidad con el modelo real según el criterio de [IA del chat web](docs/ia.md) |
| Conector y panel | Implementados, con pruebas de protocolo y un anfitrión simulado. Falta validar cada asistente por separado |
| Entrega | Imagen ARM64 y plantillas preparadas. Cada despliegue exige sus propias comprobaciones |

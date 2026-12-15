# Diseño de MisioNero

> **Vista previa.** Este documento explica por qué la versión actual funciona como funciona. Los procedimientos están en las guías enlazadas. Los controles manuales funcionan sin IA y la IA del chat web viene apagada de partida. Siguen pendientes la validación de calidad con un modelo real y la de cada asistente.

## El problema

Un asistente útil necesita entender lenguaje natural, con sus ambigüedades y sus rectificaciones. Un registro fiable necesita lo contrario, reglas cerradas y una decisión explícita. MisioNero separa ambas necesidades. Los canales conversan y proponen, el dominio calcula y solo la persona decide, en la web.

Para cada canal el diseño responde a tres preguntas. Quién puede cambiar el caso, quién puede decidir y qué llega a ver.

## El caso

Cada invitado tiene un hilo por escenario. El estado guardado es mínimo, con versión, origen, reglas y decisión. Las opciones, la ocupación y las explicaciones de los roles se calculan a partir de él en cada lectura, sobre una disponibilidad ficticia fija.

- La versión empieza en 1 y solo sube con un cambio efectivo. Repetir la regla vigente no crea otra versión.
- La decisión es terminal y conserva la versión que se mostró. A partir de ella el caso no admite cambios.
- La ocupación de la academia se deriva de la decisión. Confirmar suma una plaza a la opción elegida en la vista, sin un contador que pueda desincronizarse.

Los cuatro roles hacen visible el reparto de responsabilidades. Recepción limita la longitud de cada mensaje, Planificación el número máximo de huecos y Revisión el aforo del jueves. Se pueden ajustar con `policy` sin dar a ninguno poder de registro. Registro siempre exige una decisión explícita en la web.

## Quién puede hacer qué

| Canal | Identidad | Qué recibe | Puede proponer | Puede decidir |
| --- | --- | --- | --- | --- |
| Controles de la web | Cookie de sesión, de la que solo la huella llega a la base | El caso y sus 20 últimos mensajes | Sí | Sí |
| Chat de la web | La misma sesión, con consentimiento en cada mensaje | El modelo recibe el último texto y la ficha del caso | Una corrección validada | No |
| Asistente vinculado | Permiso OAuth ligado a un caso | La ficha del caso, sin mensajes | Con `case:propose` | No |
| Ejemplo público | Ninguna | El estado inicial ficticio | No | No |

Todas las escrituras pasan por `Store.withCase`. La transacción resuelve el titular y el caso a partir de la sesión o del permiso y toma los bloqueos en un orden fijo, invitado, permiso y caso. Después de esperar comprueba la vigencia con el reloj de PostgreSQL, ejecuta el dominio, que es síncrono, guarda el resultado y confirma. Dentro del bloqueo no se espera a ningún tercero, así que cada transacción dura lo que tarda la base.

## El modelo propone, el dominio decide

Un turno de chat atraviesa dos transacciones cortas con una llamada externa entre ambas.

1. Se validan la sesión, la versión, el consentimiento y que el caso siga abierto.
2. Se reserva una unidad de cuota global y otra del invitado en la misma transacción. Si falta cualquiera de las dos no se consume ninguna. Un intento fallido también consume.
3. Se llama al proveedor fuera de cualquier transacción, con un plazo fijo y sin reintentos.
4. La interpretación solo puede traer una corrección incremental del mismo escenario o una petición de aclaración. Cualquier decisión, herramienta o campo extra la invalida.
5. Una segunda transacción vuelve a comprobar sesión, versión y decisión. Si el caso cambió o caducó durante la espera, se descarta la respuesta completa.

Así, un modelo lento no retiene bloqueos y una respuesta tardía no pisa una corrección ni una decisión posteriores. El texto que lee la persona lo redacta el servidor a partir de la interpretación validada, y los datos que muestra proceden de la vista del dominio. Lo que escribe el usuario nunca se interpreta como orden de registro.

## Permisos frente a conversación

La conversación es privada del navegador. Los permisos describen lo que un tercero puede hacer con un caso. Por eso viven en sitios distintos y no se mezclan.

- Cada permiso tiene un identificador aleatorio generado en el servidor, titular, cliente, escenario, alcance y una caducidad que nunca supera la de la sesión.
- Las herramientas MCP toman el permiso de la credencial ya validada. Nunca aceptan un invitado o un permiso como argumento.
- Para una operación con permiso, el almacén entrega el caso sin consultar la columna de mensajes.
- Con alcance de lectura, la herramienta de propuesta no se anuncia y una invocación directa se rechaza.
- La credencial de acceso dura como máximo 30 minutos, no se renueva y no sobrevive al permiso ni a la sesión.
- Revocar es idempotente y solo afecta a permisos propios. Un fallo en la ruta privada nunca se convierte en acceso al ejemplo público.

## Idempotencia y concurrencia

La clave de idempotencia de una decisión es la terna de versión, opción y acción, junto con el invitado y el escenario. El cliente no necesita inventar claves de petición, porque la terna ya describe exactamente lo que la persona tiene delante.

| Situación | Resultado |
| --- | --- |
| Repetir una confirmación tras perder la respuesta | El mismo resultado, sin escrituras nuevas |
| Confirmar y descartar a la vez | Una sola decisión terminal y un `ALREADY_DECIDED` |
| La misma propuesta llega a la vez desde el panel y desde la web | Se aplica una y la otra recibe `VERSION_CONFLICT` |
| Proponer desde el panel con una versión antigua | `VERSION_CONFLICT` y la web muestra la versión vigente |
| Revocar mientras una propuesta espera el bloqueo | La propuesta no llega a ejecutarse |
| Caducar la sesión mientras una operación espera | La operación se rechaza |
| Recibir una respuesta de IA después de una corrección | Se descarta entera |

La web no repite una confirmación con una versión nueva de forma automática. Ante un conflicto muestra el estado actual y pide revisarlo.

## Vigencia y limpieza

La sesión vence 24 horas después del alta, sin renovarse al leer ni al escribir. Cada acceso lo comprueba bajo bloqueo, de modo que la caducidad no depende de la purga. La purga del arranque y la de cada minuto solo retiran filas vencidas, incluidos los contadores de días anteriores. La retención de copias de seguridad se gestiona aparte, como indica [PostgreSQL 18](../db/README.md).

## Coste y cuota

La IA web solo se activa con el interruptor del plan gratuito, las credenciales del servidor y dos límites positivos, uno global por día UTC y otro por invitado. Ambos valen cero por defecto y el servidor les aplica un techo. Agotar la cuota devuelve `AI_QUOTA` sin tocar el caso. El canal del asistente no consume esta cuota, porque nunca llama al modelo de la web.

## Por qué código propio

La aplicación síncrona conserva en un único proceso la identidad del invitado y la decisión transaccional. Un flujo de automatización externo obligaría a transportar ambas entre servicios y añadiría otro recorrido de errores. Por eso hay un único adaptador hacia el modelo, un único escritor hacia la base y un dominio sin dependencias de interfaz ni de infraestructura, que se prueba solo con Node.

## Ejecución

Un proceso Node 24 en un contenedor Linux ARM64 sirve la web, la API y el conector. PostgreSQL 18 ocupa un clúster exclusivo en red privada, sin puerto publicado. La web y la base son dos recursos de despliegue con variables independientes, porque Coolify entrega a cada componente todas las de su recurso y la web no debe recibir la clave del administrador. La migración se ejecuta aparte con el rol propietario y el servicio usa un rol con los permisos justos. `GET /healthz` y `GET /readyz` no consultan al modelo. Al apagarse, el servicio deja de aceptar peticiones, espera a las que están en curso, detiene la purga y cierra la base. Los pasos están en [Servicio HTTP](../src/web/README.md) y [Entrega en Linux ARM64](despliegue.md).

## Lo que aún falta comprobar

- La calidad del chat en castellano con el modelo real, con la plantilla y el criterio de [IA del chat web](ia.md). Las pruebas actuales usan un doble de transporte.
- El comportamiento real del proveedor ante el agotamiento de cuota y la ausencia de cargos en el plan elegido.
- Cada asistente por separado, con su vínculo, panel, texto, enlace y revocación, según [Conectores](conectores.md). Una prueba de protocolo no acredita el panel en una cuenta concreta.
- La capacidad del servidor y la recuperación de copias antes de cualquier despliegue.

Hasta entonces, MisioNero es una vista previa que funciona con sus controles manuales.

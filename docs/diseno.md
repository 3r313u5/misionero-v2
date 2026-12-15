# Propuesta de diseño de MisioNero

> Este documento resume una propuesta de arquitectura pendiente de validación. No describe funciones disponibles ni explica cómo ejecutar nada.

## Objetivo

Cada caso tendría un único estado compartido, atendido desde dos canales sin contradicciones.

**Chat web propio.** Usaría IA real en español para preguntar, interpretar lo que se pide y explicar cada paso. La IA no decidiría por sí sola, porque las reglas del caso y las transacciones de la base de datos validarían cada cambio. Si se agotara la cuota de IA, el chat pasaría a una alternativa sencilla y lo avisaría con claridad, sin fingir que sigue respondiendo una IA.

**Panel MCP Apps en Claude y ChatGPT.** Sería un panel visual dentro de cada asistente, sujeto a los permisos que este conceda. El modelo del asistente trabajaría con su propia cuenta y dentro de su propia interfaz, y MisioNero no haría una segunda llamada a la IA del chat web. Si el asistente no ofreciera panel, se mostraría un texto alternativo equivalente.

## Ejemplos ficticios

- **Academia.** El grupo del jueves está lleno con 6 plazas. Se propondría una séptima plaza y la persona la confirmaría desde la web de MisioNero.
- **Agenda.** Se buscarían tres huecos de 45 minutos. Si a mitad de la conversación cambian las preferencias, la búsqueda se ajustaría.

## Aislamiento y permisos

- Cada demostración sería una sesión de 24 horas.
- No entrarían datos privados ni historial real.
- Solo se compartiría un caso tras dar consentimiento en el navegador. Se compartirían datos estructurados del caso con un permiso revocable para consultarlo y proponer cambios. Nunca se compartirían mensajes completos, y el chat no pediría contraseñas, códigos ni claves.
- Solo la web de MisioNero podría confirmar una decisión, y esa confirmación quedaría ligada a la versión vigente del caso.
- Si el caso cambia, las opciones anteriores se rechazarían por obsoletas.
- Confirmar lo mismo desde los dos canales, o repetir la confirmación, tendría el mismo efecto que hacerlo una sola vez. Solo podría existir una reserva ficticia.
- Ninguna acción tendría efectos fuera de la demostración.
- Desconectar un asistente cortaría su acceso a partir de ese momento. La propuesta no promete borrar lo que un tercero ya haya visto.

## Arquitectura prevista

- Un contenedor Linux independiente.
- Código en TypeScript.
- Una base de datos PostgreSQL aislada.

## Evidencia pendiente

Antes de dar la propuesta por válida faltaría comprobar varias cosas.

- Que los dos canales puedan actuar a la vez sobre el mismo caso sin pisarse.
- Que cada sesión quede aislada de las demás.
- Que revocar el permiso y la caducidad de la sesión corten el acceso como se espera.
- Que la IA real responda bien en español.
- Que el protocolo MCP funcione con cada asistente y, después, que el panel funcione en cada uno por separado.

Hasta reunir esa evidencia, todo lo anterior sigue siendo una propuesta.

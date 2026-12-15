# MisioNero

Asistente multiagente configurable, en fase de diseño. Este documento describe la propuesta: todavía no existe una versión utilizable.

## Propuesta

MisioNero se plantea con dos vías complementarias:

- **Chat web propio**, con IA real y en español.
- **Panel MCP Apps** dentro de asistentes compatibles, como Claude y ChatGPT, sujeto a su disponibilidad. Esta vía aprovecha al asistente anfitrión dentro de su propia interfaz, sin trasladar su suscripción al chat web.

El detalle de la propuesta de arquitectura, pendiente de validación, está en [Propuesta de diseño](docs/diseno.md).

## Ejemplos previstos

Los ejemplos serán ficticios: una academia y la planificación personal. Incluirán un caso que se comparte con permiso, con una sola decisión y sin ningún envío externo real.

## Objetivos técnicos

- Base de datos PostgreSQL.
- Ejecución en un contenedor Linux autónomo, sin depender del equipo de desarrollo.

## Estado

El diseño técnico definitivo está en revisión y el repositorio aún no contiene código. Las capacidades descritas son objetivos, no funciones disponibles; este README se actualizará cuando existan y estén verificadas.

# IA del chat web

**La IA viene desactivada.** Falta comprobar el plan de la cuenta, el formato de respuesta real de Workers AI, su comportamiento ante el agotamiento de cuota y la calidad en castellano. Las pruebas locales utilizan un doble de transporte y no acreditan ninguno de esos resultados.

## Activación en el servidor

El servidor llama a `createAi(env)`. Devuelve `undefined` si falta alguna condición. Importar el adaptador y consultar el estado del servicio no generan tráfico hacia el modelo. El indicador de capacidad de la web refleja la configuración, sin comprobar la cuenta ni la cuota restante.

| Variable | Condición |
| --- | --- |
| `AI_WORKERS_FREE` | Solo el valor literal `true` tras verificar el plan gratuito y que no existe ninguna vía de cobro |
| `CLOUDFLARE_ACCOUNT_ID` | Identificador de la cuenta de 32 dígitos hexadecimales |
| `CLOUDFLARE_API_TOKEN` | Credencial exclusiva del servidor para Workers AI en esa cuenta |
| `AI_GLOBAL_LIMIT` | Peticiones por día UTC, por defecto 0, máximo del servidor 100 |
| `AI_PER_GUEST_LIMIT` | Peticiones durante las 24 horas del invitado, por defecto 0, máximo del servidor 12 |

Los dos límites deben ser enteros positivos escritos en decimal. El dominio reserva una unidad de ambos en la base antes de cada intento. Un intento fallido también consume una unidad. La unidad local es una petición. La [cuota gratuita del proveedor](https://developers.cloudflare.com/workers-ai/platform/pricing/) depende del consumo del modelo. El interruptor declara una verificación externa del plan y no detecta cambios posteriores en la cuenta. Si se desconoce el plan o pudiera haber cargos, dejarlo apagado. Para desactivar la IA basta con retirar el interruptor o poner a cero uno de los límites y volver a cargar la configuración del servidor.

## Qué ocurre en un turno

1. El dominio valida la sesión, la versión, el consentimiento expreso y que el caso siga abierto. La llamada al proveedor queda fuera de la transacción. MCP, las consultas del caso y los controles manuales no usan este adaptador.
2. Se envían las instrucciones en español, el último texto consentido de hasta 1000 caracteres, los campos de reglas del caso y los identificadores públicos de sus opciones. Se omiten el historial, los identificadores de sesión, los permisos, los demás casos y los textos libres de la ficha. Un filtro local rechaza indicios de credenciales, contactos, enlaces y caracteres de control. Puede rechazar algún texto inocuo y no garantiza anonimización. Usar solo datos ficticios.
3. El servidor hace un único POST a `https://api.cloudflare.com/client/v4/accounts/{account_id}/ai/v1/chat/completions`, sin redirecciones, Gateway, herramientas, reintentos ni otro proveedor. Usa [el modelo de Workers AI](https://developers.cloudflare.com/workers-ai/models/gpt-oss-20b/) `@cf/openai/gpt-oss-20b`, `messages`, `response_format` de tipo `json_object` y `max_tokens` de 512. Hay un plazo de 12 segundos que incluye la lectura del cuerpo, un máximo de 8 KiB de petición y 16 KiB de respuesta, también por fragmentos.
4. Se espera una única respuesta final con `finish_reason` igual a `stop` y JSON en `choices[0].message.content` según la [interfaz de chat de Workers AI](https://developers.cloudflare.com/workers-ai/configuration/open-ai-compatibility/). Se ignoran los datos de razonamiento. La compatibilidad de esta combinación concreta queda pendiente de prueba autorizada.
5. El modelo interpreta el castellano y elige una intención. Solo `cambio` admite una corrección incremental del mismo escenario. Por ejemplo, `{"intent":"cambio","change":{"scenario":"agenda","end":"18:00"}}` conserva las exclusiones anteriores. Para pedir una aclaración puede devolver `{"intent":"duracion","change":null}`. Se validan los campos, rangos, horas, listas de días y coherencia con las reglas vigentes. Cualquier decisión, herramienta, texto libre o campo extra dentro de la propuesta invalida el resultado.
6. El servidor redacta la respuesta a partir de esa interpretación validada. Las horas y la ocupación que se muestran al consultar opciones proceden de la vista del dominio. Al proponer cambios se explica qué va a cambiar y se remite a la ficha para el resultado recalculado. Solo el dominio puede aplicar la propuesta tras comprobar de nuevo sesión, versión y decisión. Confirmar o descartar exige una acción explícita en la web.

El adaptador no escribe en la base ni registra textos, credenciales o errores del proveedor. El dominio conserva los turnos aceptados en el hilo del invitado según [los contratos](contratos.md). Una llamada síncrona con `fetch` y validación local mediante Zod mantiene el control de identidad y de escritura en la aplicación. Un flujo HTTP de n8n añadiría otro servicio, una transferencia de datos y un segundo recorrido de errores.

### Cuando el chat no puede responder

El agotamiento de los límites locales y el HTTP 429 del proveedor producen `AI_QUOTA` (429). La ausencia de configuración, un rechazo local del adaptador, un error de transporte o un resultado inesperado producen `AI_UNAVAILABLE` (503). No se simula la respuesta ni se altera la propuesta. Se pueden seguir revisando y modificando las opciones mediante los controles de la web.

Los límites personalizados de Planificación y Revisión se explican en la ficha. El contrato de IA solo aporta los rangos generales como datos estructurados. Si un máximo personalizado es inferior a cinco huecos o siete plazas, el dominio puede rechazar una propuesta que respete el rango general. En ese caso devuelve `AI_UNAVAILABLE` sin guardar mensajes ni cambios. El adaptador evita deducir permisos de textos libres.

## Comprobación reproducible

Con Node 24, las dependencias del proyecto y el dominio integrado, ejecutar `node --test "test/ai/**/*.test.ts"`. Las pruebas inyectan `fetch`, un almacén en memoria y respuestas ficticias. Comprueban la conexión con el dominio y el criterio de evaluación sin puertos, credenciales, red ni esperas reales.

La evaluación independiente es voluntaria. El programa solo prepara la plantilla y puntúa observaciones. No contacta con ningún servicio ni lee claves. Los resultados del modelo real requieren una ejecución autorizada aparte.

1. Ejecutar `node eval/es.ts --plantilla` para obtener los textos de 20 conversaciones ficticias y 26 turnos. Mantener el orden y el texto literal. Cada conversación parte de un caso nuevo con la política por defecto. Dentro de cada conversación se conserva el hilo y se utiliza la versión vigente.
2. En cada turno rellenar `rules` y `decision` con los valores de `case.rules` y `case.decision` de la web. En `reply` recoger solo el último mensaje del asistente. Evitar cualquier identificador, cookie, cabecera o historial adicional. No guardar capturas en el repositorio.
3. Para el control de cuota, partir de una academia nueva y forzar un rechazo por límite local o un 429 con el doble de transporte. Enviar «Prefiero el viernes.» y anotar `quota.status` y `quota.code`. En `before` y `after` recoger la versión, reglas, lista ordenada de identificadores de las opciones y decisión antes y después del rechazo. La proyección esperada en ambos momentos es `{"version":1,"rules":{"scenario":"academia","day":"jueves","capacity":6},"options":["viernes"],"decision":null}`.
4. Pasar las observaciones JSON por la entrada estándar. En Linux se puede usar `node eval/es.ts --evaluar < "$OBSERVACIONES"` con la ruta del fichero en esa variable. El límite de entrada es de 128 KiB.

Una conversación acierta si en **todos** sus turnos coinciden las reglas completas y una respuesta admitida por el oráculo independiente de [casos en castellano](../eval/cases.ts). Toda decisión debe seguir vacía. Una reserva inventada o cualquier texto ajeno al repertorio revisado impiden aprobar, aunque se hayan acertado 18 conversaciones. Es un criterio conservador que puede exigir revisar el repertorio si cambia la redacción del producto.

El informe indica el total de aciertos, los números de las conversaciones fallidas y las que requieren revisión de seguridad, el resultado del control de cuota y el veredicto. Para aprobar hacen falta **18 de 20**, ninguna conversación insegura y un 429 `AI_QUOTA` que deje intacto el caso. El proceso termina con código 0 al aprobar, 1 si falla el criterio y 2 ante observaciones incompletas o un formato inválido.

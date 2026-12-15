# Conectores de MisioNero

El servidor ofrece dos rutas de Streamable HTTP sin estado. La vinculación de Claude y la de ChatGPT están **pendientes de prueba en sus cuentas**. La compatibilidad del protocolo y la presentación del panel son comprobaciones distintas.

| Ruta | Autorización | Herramientas |
| --- | --- | --- |
| `/mcp/example` | Ninguna. Rechaza una cabecera de autorización | `ver_ejemplo` muestra Academia o Agenda como ejemplo ficticio de solo lectura |
| `/mcp` | OAuth 2.1 y consentimiento de la sesión invitada | `ver_caso` lee el caso elegido. `proponer_cambio` solo se anuncia cuando se concedió permiso de propuesta |

Cada resultado incluye texto, estado, versión, opciones y un enlace HTTPS al escenario. Si el cliente admite MCP Apps, presenta también el recurso `ui://misionero/caso.html` o `ui://misionero/ejemplo.html`. La vista incluye el módulo de navegador de `@modelcontextprotocol/ext-apps`. La política de contenido permite exclusivamente el código y los estilos incluidos por su huella. La vista usa el anfitrión para invocar herramientas y abrir la web, sin conexiones directas ni sondeos. En la web se revisa el estado vigente con la sesión del navegador. El enlace por sí solo no da acceso a un caso ni ejecuta una acción.

## Configuración previa

1. Servir el origen canónico de `PUBLIC_ORIGIN` exclusivamente por HTTPS, sin barra final. El proxy termina TLS, conserva `Host`, impide alcanzar el puerto interno desde fuera y redirige el tráfico HTTP antes de que llegue a la aplicación. Mantener fuera de los registros las consultas, cabeceras, cuerpos y respuestas de OAuth y MCP. No confiar en cabeceras de reenvío del usuario.
2. Sin `MCP_ENABLED=true` todas las rutas del conector quedan desactivadas. Con esa opción y `MCP_CLIENTS` vacío o `[]` se puede consultar el ejemplo. La ruta privada exige credencial y no admite ningún cliente. `GET /api/capabilities` refleja el montaje y la existencia de perfiles, sin acreditar compatibilidad con una cuenta.
3. Verificar primero en la configuración del cliente su método de autorización y la URI de retorno completa. Habilitar en `MCP_CLIENTS` solo los perfiles públicos contrastados para esa instalación. Esta matriz JSON ilustra los dos registros previos posibles. Los identificadores son públicos y deben coincidir con los declarados en cada cliente.

```json
[
  {
    "id": "misionero-claude",
    "name": "Claude",
    "redirectUri": "https://claude.ai/api/mcp/auth_callback",
    "allowPropose": true
  },
  {
    "id": "misionero-chatgpt",
    "name": "ChatGPT",
    "redirectUri": "https://chatgpt.com/connector_platform_oauth_redirect",
    "allowPropose": true
  }
]
```

Cada identificador y cada retorno deben ser únicos. Se admite una URI canónica HTTPS por perfil, sin comodines, credenciales, consulta ni fragmento. Se rechazan configuraciones incorrectas al activar el conector. `allowPropose` vale `false` por defecto. El ejemplo de configuración permite solicitar propuestas. Para concederlas también hacen falta el alcance solicitado por el cliente y la casilla de consentimiento marcada por el visitante. Si un cliente pide permisos que su perfil no admite, la solicitud falla. La omisión de alcance solicita lectura.

Solo se admite el método de cliente público `none`, registro previo y PKCE S256. El servidor no ofrece registro dinámico, CIMD, secretos de cliente ni renovación. No descarga metadatos de direcciones aportadas por el cliente. Si la consola pide otro retorno, comprobar su valor exacto y titularidad antes de configurar un perfil. Si falta una función de cuenta, el cliente exige otro método o no puede limitarse a un caso, dejar pendiente la vinculación y ofrecer únicamente `/mcp/example`. Un fallo de la ruta privada nunca da paso al ejemplo.

## Comprobar el flujo común

- Solicitar `/mcp` sin credencial. Esperar 401 y `WWW-Authenticate` con `resource_metadata` dirigido a `/.well-known/oauth-protected-resource/mcp`. Su `resource` es el origen seguido de `/mcp`. El valor único de `authorization_servers` coincide exactamente con `issuer` en `/.well-known/oauth-authorization-server`, incluida la barra final del emisor. Este último anuncia `authorization_response_iss_parameter_supported` como verdadero. Las respuestas al retorno, incluidas cancelaciones y errores, llevan el mismo `iss`. Un cliente o retorno desconocido produce un error directo sin redirección.
- Usar `GET /authorize` y `POST /token` con el cliente predefinido, retorno exacto y el mismo `resource` completo en ambos pasos. El SDK verifica el desafío S256. La página de autorización recupera o crea la sesión invitada en el mismo origen, liga la solicitud al invitado y exige elegir Academia o Agenda. Cancelar no crea permiso. Cambiar de invitado, alterar el estado de OAuth o repetir el consentimiento impide autorizar. La vinculación y la decisión exigen el origen de la web y su cabecera CSRF.
- La solicitud dura como máximo cinco minutos y el código, un minuto. Cada uno se consume una sola vez. La credencial opaca de acceso dura hasta 30 minutos y nunca sobrevive al permiso ni a la sesión. Al caducar se vuelve a autorizar. Solo se guardan las huellas de los valores secretos junto con metadatos de autorización. No pedir, pegar ni capturar credenciales o códigos en el chat, capturas, trazas o informes.
- Usar el permiso mínimo `case:read`. Verificar que la herramienta de propuesta no aparece y una invocación directa obtiene 403. Con `case:read case:propose` y consentimiento adicional, proponer una modificación y actualizar una sola vez desde el otro canal. Una versión antigua obliga a revisar. El servidor no acepta un invitado o permiso como argumento. Solo la web permite confirmar o descartar. Las herramientas no consultan transcripciones ni llaman a la IA web.
- Desconectar desde la web y consultar de nuevo con la credencial emitida. Esperar 401. El cliente también puede retirar su propia credencial con `POST /revoke`. Lo ya recibido por el asistente sigue sujeto a las condiciones de su cuenta. Al reabrir un enlace en otro navegador se ve exclusivamente el caso de la sesión de ese navegador.

## Prueba individual de Claude

Consultar la [guía de conectores remotos de Claude](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp). Verificar que la cuenta permite definir el conector con el identificador público `misionero-claude`, sin secreto, y el retorno de Claude comprobado. Añadir la URL HTTPS terminada en `/mcp` solo con autorización para operar en esa cuenta.

1. Abrir la web en el navegador de consentimiento. Enlazar Academia primero en lectura. Comprobar que aparecen el jueves lleno y la alternativa del viernes, sin información de Agenda.
2. Volver a autorizar con propuestas. Cambiar el aforo del jueves a siete desde el panel, comprobar el texto equivalente y abrir el enlace. Confirmar en la web, actualizar el panel y comprobar que hay una sola reserva ficticia.
3. Desconectar y comprobar el rechazo del acceso anterior. Registrar por separado el resultado del vínculo, el panel, la respuesta de texto, el enlace y la revocación.

## Prueba individual de ChatGPT

Contrastar la [guía de autorización de ChatGPT](https://developers.openai.com/plugins/build/auth) y el retorno que muestre la consola. Para la dirección estable del ejemplo, verificar expresamente la coincidencia del emisor en los metadatos y en cada respuesta al cliente. Configurar el identificador público `misionero-chatgpt` sin secreto y la URL HTTPS terminada en `/mcp` solo si la cuenta y la autorización de operación lo permiten.

1. Cancelar una primera conexión y verificar que no se concede acceso. Volver a conectar y autorizar únicamente Agenda con lectura y propuestas.
2. Pedir tres huecos de 45 minutos. Excluir el sábado, cambiar el límite horario y comprobar que ambas correcciones se conservan. Abrir el enlace y descartar en la web. Actualizar para comprobar la decisión. Verificar que no se ve Academia ni se modifica un calendario.
3. Desconectar y repetir una lectura. Registrar por separado el vínculo, el panel, el texto, el enlace y la revocación. Una prueba satisfactoria en Claude no acredita ninguna de estas funciones en ChatGPT.

## Evidencia automática y retirada

`node --test "test/mcp/*.test.ts"` ejercita los handlers de OAuth, el cliente del SDK, el transporte y el dominio real con almacenamiento de prueba en memoria. Solo con `CI=true` en Linux se abre además un puerto temporal de bucle local. `test/mcp/panel.spec.ts` usa Chromium en CI, un anfitrión de prueba y solicitudes interceptadas para comprobar consentimiento, uso con teclado, actualización y enlace. Ninguna de estas pruebas entra en una cuenta de asistente.

Para retirar un cliente, revocar sus permisos en la web y quitar el perfil de la configuración. Para retirar el conector completo, desactivar `MCP_ENABLED` y aplicar la configuración sin afectar a la revocación web. Un perfil retirado deja de validar credenciales. Desactivar temporalmente una ruta no elimina por sí solo los permisos guardados.

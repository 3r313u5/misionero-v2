-- El reloj de pared avanza también mientras una transacción espera un bloqueo.
CREATE FUNCTION misio.clock_ms() RETURNS bigint
LANGUAGE sql VOLATILE
RETURN floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint;
REVOKE ALL ON FUNCTION misio.clock_ms() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION misio.clock_ms() TO misio_app;

CREATE TABLE misio.guests (
  id text PRIMARY KEY,
  created_ms bigint NOT NULL DEFAULT misio.clock_ms(),
  expires_ms bigint NOT NULL,
  ai_used bigint NOT NULL DEFAULT 0 CHECK (ai_used >= 0),
  CHECK (expires_ms <= created_ms + 86400000)
);
CREATE INDEX guests_expiry ON misio.guests (expires_ms);

-- Una fila por hilo desde el alta. El estado terminal contiene la única decisión
-- y su efecto. No hay bitácora de reintentos ni una segunda reserva que insertar.
CREATE TABLE misio.cases (
  guest_id text REFERENCES misio.guests ON DELETE CASCADE,
  scenario text CHECK (scenario IN ('academia', 'agenda')),
  state jsonb,
  messages jsonb NOT NULL DEFAULT '[]',
  PRIMARY KEY (guest_id, scenario),
  CHECK (state IS NULL OR state->'rules'->>'scenario' = scenario),
  CHECK (jsonb_typeof(messages) = 'array' AND jsonb_array_length(messages) <= 20)
);

CREATE TABLE misio.grants (
  id text PRIMARY KEY,
  guest_id text NOT NULL REFERENCES misio.guests ON DELETE CASCADE,
  client_id text NOT NULL,
  scenario text NOT NULL CHECK (scenario IN ('academia', 'agenda')),
  scopes text[] NOT NULL CHECK (scopes @> ARRAY['case:read']
                           AND scopes <@ ARRAY['case:read', 'case:propose']),
  expires_ms bigint NOT NULL,
  revoked_ms bigint,
  UNIQUE (guest_id, id)
);
CREATE INDEX grants_expiry ON misio.grants (expires_ms);

CREATE TABLE misio.oauth (
  key_hash bytea PRIMARY KEY CHECK (octet_length(key_hash) = 32),
  guest_id text REFERENCES misio.guests ON DELETE CASCADE,
  grant_id text,
  body jsonb NOT NULL,
  expires_ms bigint NOT NULL,
  CHECK (grant_id IS NULL OR guest_id IS NOT NULL),
  FOREIGN KEY (guest_id, grant_id) REFERENCES misio.grants (guest_id, id) ON DELETE CASCADE
);
CREATE INDEX oauth_owner ON misio.oauth (guest_id, grant_id);
CREATE INDEX oauth_expiry ON misio.oauth (expires_ms);

-- Solo un agregado anónimo por día UTC. La parte individual vive con el invitado.
CREATE TABLE misio.ai_days (
  utc_day date PRIMARY KEY,
  used bigint NOT NULL CHECK (used > 0)
);

GRANT SELECT ON misio.schema_version TO misio_app;
GRANT SELECT, INSERT (id, expires_ms), UPDATE (ai_used), DELETE ON misio.guests TO misio_app;
GRANT SELECT, INSERT (guest_id, scenario), UPDATE (state, messages) ON misio.cases TO misio_app;
GRANT SELECT, INSERT (id, guest_id, client_id, scenario, scopes, expires_ms),
  UPDATE (revoked_ms), DELETE ON misio.grants TO misio_app;
GRANT SELECT, INSERT, DELETE ON misio.oauth TO misio_app;
GRANT SELECT, INSERT, UPDATE (used), DELETE ON misio.ai_days TO misio_app;

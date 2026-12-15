-- Una sola vez con psql 18 como administrador del clúster nuevo y exclusivo.
\set ON_ERROR_STOP on
\set ECHO none
\set VERBOSITY terse
\set owner_password ''
\set app_password ''
\getenv owner_password MISIO_OWNER_PASSWORD
\getenv app_password MISIO_APP_PASSWORD

BEGIN;
SET LOCAL search_path = pg_catalog;
SET LOCAL log_statement = 'none';
SET LOCAL log_min_duration_statement = -1;
SET LOCAL log_min_duration_sample = -1;
SET LOCAL log_min_error_statement = 'panic';
SET LOCAL password_encryption = 'scram-sha-256';

DO $$
BEGIN
  IF current_setting('server_version_num')::integer / 10000 <> 18
     OR current_database() NOT IN ('misio', 'misio_test')
     OR EXISTS (SELECT FROM pg_namespace WHERE nspname NOT IN ('public', 'information_schema')
                AND nspname !~ '^pg_')
     OR EXISTS (SELECT FROM pg_class WHERE relnamespace = 'public'::regnamespace) THEN
    RAISE EXCEPTION 'Se requiere una base exclusiva y vacía de PostgreSQL 18';
  END IF;
END
$$;

SELECT (length(:'owner_password') > 0 AND length(:'app_password') > 0
        AND :'owner_password' <> :'app_password') AS passwords_ok \gset
\if :passwords_ok
  CREATE ROLE misio_owner LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE
    NOREPLICATION NOBYPASSRLS PASSWORD :'owner_password';
  CREATE ROLE misio_app LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE
    NOREPLICATION NOBYPASSRLS PASSWORD :'app_password';
\else
  DO $$ BEGIN RAISE EXCEPTION 'Se requieren dos contraseñas distintas'; END $$;
\endif
\unset owner_password
\unset app_password

REVOKE ALL ON DATABASE :"DBNAME" FROM PUBLIC;
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT CONNECT ON DATABASE :"DBNAME" TO misio_owner, misio_app;
CREATE SCHEMA misio AUTHORIZATION misio_owner;
GRANT USAGE ON SCHEMA misio TO misio_app;
ALTER ROLE misio_owner SET search_path = pg_catalog;
ALTER ROLE misio_app SET search_path = pg_catalog;
ALTER ROLE misio_app SET log_parameter_max_length = 0;
ALTER ROLE misio_app SET log_parameter_max_length_on_error = 0;
COMMIT;

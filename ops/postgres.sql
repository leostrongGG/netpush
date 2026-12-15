\set ON_ERROR_STOP on
\getenv app_password APP_PASSWORD
\getenv admin_password POSTGRES_PASSWORD
BEGIN;
SET LOCAL password_encryption = 'scram-sha-256';
SELECT 'CREATE ROLE netpush_app' WHERE NOT EXISTS (
  SELECT FROM pg_roles WHERE rolname = 'netpush_app'
) \gexec
ALTER ROLE netpush_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD :'app_password';
ALTER ROLE netpush PASSWORD :'admin_password';
SELECT format('GRANT CONNECT ON DATABASE %I TO netpush_app',current_database()) \gexec
GRANT USAGE, CREATE ON SCHEMA public TO netpush_app;
SELECT format('ALTER TABLE public.%I OWNER TO netpush_app', tablename)
FROM pg_tables WHERE schemaname = 'public' AND tableowner = 'netpush'
  AND tablename IN ('companies','users','company_admins','notifications','meta') \gexec
COMMIT;

\getenv ntfy_password NTFY_DB_PASSWORD
SET password_encryption = 'scram-sha-256';
SELECT 'CREATE ROLE ntfy_app' WHERE NOT EXISTS (
  SELECT FROM pg_roles WHERE rolname = 'ntfy_app'
) \gexec
ALTER ROLE ntfy_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD :'ntfy_password';
SELECT 'CREATE DATABASE ntfy_db OWNER ntfy_app' WHERE NOT EXISTS (
  SELECT FROM pg_database WHERE datname = 'ntfy_db'
) \gexec
REVOKE ALL ON DATABASE ntfy_db FROM PUBLIC;
GRANT CONNECT ON DATABASE ntfy_db TO ntfy_app;

-- Least-privilege runtime role (COMPLIANCE_SECURITY.md: "no UPDATE/DELETE permission for app DB
-- user on audit table"). Migrations run as the schema owner; the API connects as a separate role
-- that can read and write data but cannot change the schema, disable triggers, or rewrite the
-- append-only tables. Call after creating the role and again after every migration
-- (scripts/db-app-role.sh does both). Idempotent.
CREATE OR REPLACE FUNCTION roundup_grant_runtime_privileges(app_role text) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO %I', current_database(), app_role);
  EXECUTE format('GRANT USAGE ON SCHEMA public TO %I', app_role);
  EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO %I', app_role);
  EXECUTE format('GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO %I', app_role);
  -- Append-only: the ledger and the audit log can only be read and added to.
  EXECUTE format('REVOKE UPDATE, DELETE, TRUNCATE ON "audit_logs", "journal_entries" FROM %I', app_role);
  -- Migration history is the owner's business.
  EXECUTE format('REVOKE ALL ON "_prisma_migrations" FROM %I', app_role);
END;
$$;

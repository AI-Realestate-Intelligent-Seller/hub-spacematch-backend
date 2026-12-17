-- kohda_admin: the limited database login Kohda uses for admins' database requests (modules/admin-db).
-- Business tables in public only: read and change rows, never create, alter, drop or empty tables, and never the
-- sign-in, OAuth or API key tables, nor share-link tokens. No login and no password here: an admin turns login on
-- once in the Supabase SQL editor (alter role kohda_admin login password '…') and sets ADMIN_DB_URL.
-- BYPASSRLS: every Hub table has RLS on with no policies (the API owns access), so without it the role sees no rows.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'kohda_admin') THEN
    CREATE ROLE kohda_admin NOLOGIN BYPASSRLS;
  END IF;
END $$;--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO kohda_admin;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO kohda_admin;--> statement-breakpoint
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO kohda_admin;--> statement-breakpoint
-- Tables later migrations add (run by this same owner) are included automatically.
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO kohda_admin;--> statement-breakpoint
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO kohda_admin;--> statement-breakpoint
-- Secrets: sign-in sessions and passwords, OAuth and API tokens, signed links.
REVOKE ALL ON TABLE accounts, sessions, verifications, user_access_links, view_as_sessions, slack_workspaces,
  dotloop_connections, drive_connections, fub_connections FROM kohda_admin;--> statement-breakpoint
-- Share-link tokens: every other column stays readable (a column-level grant replaces the table-level SELECT).
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['listings', 'desk_leads', 'why_links', 'review_requests'] LOOP
    EXECUTE format('REVOKE SELECT ON TABLE %I FROM kohda_admin', t);
    EXECUTE format('GRANT SELECT (%s) ON TABLE %I TO kohda_admin', (
      SELECT string_agg(quote_ident(column_name), ', ' ORDER BY ordinal_position)
      FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = t AND column_name <> 'token'
    ), t);
  END LOOP;
END $$;

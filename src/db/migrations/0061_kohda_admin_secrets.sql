-- Kohda's database tool (kohda_admin, 0047): tables added since then were opened to it automatically. Close the ones
-- that hold secrets, and open the ordinary columns added to listings and the other share-link tables since 0047.
REVOKE ALL ON TABLE "github_connections", "push_subscriptions" FROM kohda_admin;--> statement-breakpoint
-- Share-link tokens and sign-in keys: every other column stays readable. A column added to one of these tables later
-- needs this block again in its own migration.
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('listings', 'token'), ('desk_leads', 'token'), ('why_links', 'token'), ('review_requests', 'token'),
    ('cma_report_links', 'token'), ('doc_shares', 'token'), ('open_houses', 'signin_key')
  ) AS v(t, secret) LOOP
    EXECUTE format('REVOKE SELECT ON TABLE %I FROM kohda_admin', r.t);
    EXECUTE format('GRANT SELECT (%s) ON TABLE %I TO kohda_admin', (
      SELECT string_agg(quote_ident(column_name), ', ' ORDER BY ordinal_position)
      FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = r.t AND column_name <> r.secret
    ), r.t);
  END LOOP;
END $$;

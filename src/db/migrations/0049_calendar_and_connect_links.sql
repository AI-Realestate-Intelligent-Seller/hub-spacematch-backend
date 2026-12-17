CREATE TABLE "calendar_connections" (
	"id" text PRIMARY KEY NOT NULL,
	"user_email" text NOT NULL,
	"google_email" text NOT NULL,
	"refresh_token" text NOT NULL,
	"scope" text NOT NULL,
	"sync_hub" boolean DEFAULT true NOT NULL,
	"last_sync_at" timestamp with time zone,
	"last_error" text,
	"connected_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "calendar_connections" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "calendar_synced_events" (
	"id" text PRIMARY KEY NOT NULL,
	"user_email" text NOT NULL,
	"source" text NOT NULL,
	"source_id" text NOT NULL,
	"google_event_id" text NOT NULL,
	"fingerprint" text NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "calendar_synced_events" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "connect_links" (
	"id" text PRIMARY KEY NOT NULL,
	"token_hash" text NOT NULL,
	"user_id" text NOT NULL,
	"app" text NOT NULL,
	"slack_team" text,
	"from_slack" text,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "connect_links" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE UNIQUE INDEX "calendar_connections_user_idx" ON "calendar_connections" USING btree ("user_email");--> statement-breakpoint
CREATE UNIQUE INDEX "calendar_synced_events_item_idx" ON "calendar_synced_events" USING btree ("user_email","source","source_id");--> statement-breakpoint
CREATE INDEX "calendar_synced_events_user_idx" ON "calendar_synced_events" USING btree ("user_email");--> statement-breakpoint
CREATE UNIQUE INDEX "connect_links_token_idx" ON "connect_links" USING btree ("token_hash");--> statement-breakpoint
-- Kohda's database tool (kohda_admin, 0047) never sees Google sign-ins or connect-link tokens.
REVOKE ALL ON "calendar_connections", "connect_links" FROM kohda_admin;
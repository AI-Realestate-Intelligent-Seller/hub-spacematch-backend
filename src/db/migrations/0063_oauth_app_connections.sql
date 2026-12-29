CREATE TABLE "oauth_app_connections" (
	"id" text PRIMARY KEY NOT NULL,
	"provider" text NOT NULL,
	"user_id" text NOT NULL,
	"email" text NOT NULL,
	"access_token" text NOT NULL,
	"refresh_token" text,
	"expires_at" timestamp with time zone,
	"scope" text DEFAULT '' NOT NULL,
	"account_id" text,
	"account_label" text NOT NULL,
	"needs_reconnect" boolean DEFAULT false NOT NULL,
	"last_error" text,
	"last_error_at" timestamp with time zone,
	"connected_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "oauth_app_connections" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "oauth_app_connections" ADD CONSTRAINT "oauth_app_connections_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "oauth_app_connections_provider_user_idx" ON "oauth_app_connections" USING btree ("provider","user_id");--> statement-breakpoint
-- Kohda's database tool (kohda_admin, 0047) never sees Canva / Zenlist / Giraffe360 tokens.
REVOKE ALL ON "oauth_app_connections" FROM kohda_admin;
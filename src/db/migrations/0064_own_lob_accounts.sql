-- Each person's own Lob account, and which account a mailing uses. This was 0063_own_lob_accounts until a merge left it
-- out of the journal; a database that already ran that one can safely run this too.
CREATE TABLE IF NOT EXISTS "lob_connections" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text,
	"email" text NOT NULL,
	"test_key" text NOT NULL,
	"test_hint" text NOT NULL,
	"live_key" text,
	"live_hint" text,
	"connected_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "lob_connections" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "mail_campaigns" ADD COLUMN IF NOT EXISTS "lob_account" text;--> statement-breakpoint
ALTER TABLE "lob_connections" DROP CONSTRAINT IF EXISTS "lob_connections_user_id_users_id_fk";--> statement-breakpoint
ALTER TABLE "lob_connections" ADD CONSTRAINT "lob_connections_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "lob_connections_email_idx" ON "lob_connections" USING btree ("email");
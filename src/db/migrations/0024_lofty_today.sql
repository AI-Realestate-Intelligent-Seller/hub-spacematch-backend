CREATE TABLE "lofty_today" (
	"agent_email" text PRIMARY KEY NOT NULL,
	"agent_name" text NOT NULL,
	"lofty_user_id" integer,
	"data" jsonb,
	"updated_at" timestamp with time zone,
	"refreshing" boolean DEFAULT false NOT NULL,
	"requested_at" timestamp with time zone,
	"error" text
);
--> statement-breakpoint
ALTER TABLE "lofty_today" ENABLE ROW LEVEL SECURITY;
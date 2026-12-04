CREATE TABLE "why_links" (
	"token" text PRIMARY KEY NOT NULL,
	"agent_slug" text NOT NULL,
	"agent_email" text NOT NULL,
	"created_by_email" text NOT NULL,
	"prospect_name" text NOT NULL,
	"path" text NOT NULL,
	"chosen_path" text,
	"channel" text NOT NULL,
	"opens" integer DEFAULT 0 NOT NULL,
	"first_opened_at" timestamp with time zone,
	"last_seen_at" timestamp with time zone,
	"section" text,
	"sections" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"actions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"requested_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "why_links" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE INDEX "why_links_agent_created_idx" ON "why_links" USING btree ("agent_email","created_at");
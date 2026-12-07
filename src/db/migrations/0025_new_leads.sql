CREATE TABLE "tracked_leads" (
	"id" text PRIMARY KEY NOT NULL,
	"lofty_lead_id" text NOT NULL,
	"name" text NOT NULL,
	"phone" text,
	"email" text,
	"source" text NOT NULL,
	"kind" text NOT NULL,
	"lead_types" jsonb NOT NULL,
	"stage" text NOT NULL,
	"agent_name" text,
	"street" text,
	"tags" jsonb NOT NULL,
	"cannot_text" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"comms" jsonb NOT NULL,
	"text_count" integer DEFAULT 0 NOT NULL,
	"handled" text,
	"handled_by" text,
	"history" jsonb NOT NULL,
	"alerted_reply_at" bigint,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tracked_leads_loftyLeadId_unique" UNIQUE("lofty_lead_id")
);
--> statement-breakpoint
ALTER TABLE "tracked_leads" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE INDEX "tracked_leads_created_idx" ON "tracked_leads" USING btree ("created_at");
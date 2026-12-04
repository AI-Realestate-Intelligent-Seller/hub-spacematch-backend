CREATE TABLE "desk_agents" (
	"email" text PRIMARY KEY NOT NULL,
	"profile" jsonb NOT NULL
);
--> statement-breakpoint
ALTER TABLE "desk_agents" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "desk_leads" (
	"id" text PRIMARY KEY NOT NULL,
	"stage" text NOT NULL,
	"agent_email" text,
	"token" text,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"data" jsonb NOT NULL
);
--> statement-breakpoint
ALTER TABLE "desk_leads" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE INDEX "desk_leads_agent_idx" ON "desk_leads" USING btree ("agent_email");--> statement-breakpoint
CREATE UNIQUE INDEX "desk_leads_token_idx" ON "desk_leads" USING btree ("token");
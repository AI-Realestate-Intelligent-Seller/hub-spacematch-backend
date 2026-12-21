CREATE TABLE "doc_shares" (
	"id" text PRIMARY KEY NOT NULL,
	"token" text NOT NULL,
	"agent_name" text NOT NULL,
	"agent_email" text NOT NULL,
	"agent_phone" text,
	"created_by_email" text NOT NULL,
	"client_name" text DEFAULT '' NOT NULL,
	"channel" text DEFAULT 'copy' NOT NULL,
	"docs" jsonb NOT NULL,
	"opens" integer DEFAULT 0 NOT NULL,
	"first_opened_at" timestamp with time zone,
	"last_opened_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "doc_shares_token_unique" UNIQUE("token")
);
--> statement-breakpoint
ALTER TABLE "doc_shares" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE INDEX "doc_shares_agent_idx" ON "doc_shares" USING btree ("agent_email","created_at");
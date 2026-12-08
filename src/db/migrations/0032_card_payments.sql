CREATE TABLE "card_payments" (
	"id" text PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"ref_id" text NOT NULL,
	"code" text NOT NULL,
	"label" text NOT NULL,
	"amount_cents" integer NOT NULL,
	"fee_cents" integer NOT NULL,
	"total_cents" integer NOT NULL,
	"agent_email" text NOT NULL,
	"agent_name" text NOT NULL,
	"started_by" text NOT NULL,
	"back_path" text NOT NULL,
	"session_id" text NOT NULL,
	"url" text NOT NULL,
	"mode" text NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"checks" integer DEFAULT 0 NOT NULL,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"paid_at" timestamp with time zone,
	CONSTRAINT "card_payments_sessionId_unique" UNIQUE("session_id")
);
--> statement-breakpoint
ALTER TABLE "card_payments" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE INDEX "card_payments_ref_idx" ON "card_payments" USING btree ("kind","ref_id");--> statement-breakpoint
CREATE INDEX "card_payments_created_idx" ON "card_payments" USING btree ("created_at");
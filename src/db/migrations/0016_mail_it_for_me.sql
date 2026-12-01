CREATE TABLE "agent_mail_addresses" (
	"email" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"line1" text NOT NULL,
	"line2" text,
	"city" text NOT NULL,
	"state" text NOT NULL,
	"zip" text NOT NULL,
	"updated_by" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "agent_mail_addresses" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "mail_campaigns" (
	"id" text PRIMARY KEY NOT NULL,
	"order_id" text,
	"drop" integer,
	"name" text NOT NULL,
	"design" text NOT NULL,
	"agent_email" text NOT NULL,
	"agent_name" text NOT NULL,
	"created_by_email" text NOT NULL,
	"households" integer DEFAULT 0 NOT NULL,
	"scans" integer DEFAULT 0 NOT NULL,
	"scanned_households" integer DEFAULT 0 NOT NULL,
	"leads" integer DEFAULT 0 NOT NULL,
	"lob_status" text,
	"lob_proof_url" text,
	"lob_proof_thumbs" jsonb,
	"lob_error" text,
	"lob_mode" text,
	"lob_run" integer DEFAULT 0 NOT NULL,
	"lob_sent" integer DEFAULT 0 NOT NULL,
	"lob_failed" integer DEFAULT 0 NOT NULL,
	"lob_expected" text,
	"lob_amount" real,
	"lob_approved_at" timestamp with time zone,
	"lob_approved_by" text,
	"copy_lob_id" text,
	"copy_to" text,
	"copy_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "mail_campaigns" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "mail_households" (
	"id" text PRIMARY KEY NOT NULL,
	"campaign_id" text NOT NULL,
	"code" text NOT NULL,
	"name_line" text NOT NULL,
	"who" text NOT NULL,
	"mail_addr" text NOT NULL,
	"mail_city" text NOT NULL,
	"mail_state" text NOT NULL,
	"mail_zip" text NOT NULL,
	"prop_addr" text NOT NULL,
	"prop_short" text NOT NULL,
	"scans" integer DEFAULT 0 NOT NULL,
	"first_scan_at" timestamp with time zone,
	"last_scan_at" timestamp with time zone,
	"lead_at" timestamp with time zone,
	"submission_id" text,
	"lob_id" text,
	"lob_error" text
);
--> statement-breakpoint
ALTER TABLE "mail_households" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "seller_list_orders" ADD COLUMN "mail" jsonb;--> statement-breakpoint
ALTER TABLE "mail_households" ADD CONSTRAINT "mail_households_campaign_id_mail_campaigns_id_fk" FOREIGN KEY ("campaign_id") REFERENCES "public"."mail_campaigns"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "mail_campaigns_order_idx" ON "mail_campaigns" USING btree ("order_id","drop");--> statement-breakpoint
CREATE INDEX "mail_campaigns_agent_idx" ON "mail_campaigns" USING btree ("agent_email","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "mail_households_code_idx" ON "mail_households" USING btree ("code");--> statement-breakpoint
CREATE INDEX "mail_households_campaign_idx" ON "mail_households" USING btree ("campaign_id");
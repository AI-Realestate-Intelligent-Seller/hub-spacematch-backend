ALTER TABLE "mail_campaigns" ADD COLUMN "status" text DEFAULT 'draft' NOT NULL;--> statement-breakpoint
ALTER TABLE "mail_campaigns" ADD COLUMN "note" text;--> statement-breakpoint
ALTER TABLE "mail_campaigns" ADD COLUMN "cost" real;--> statement-breakpoint
ALTER TABLE "mail_campaigns" ADD COLUMN "mailed_on" text;--> statement-breakpoint
ALTER TABLE "mail_campaigns" ADD COLUMN "wp_code" text;--> statement-breakpoint
ALTER TABLE "mail_campaigns" ADD COLUMN "wp_scans" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "mail_campaigns" ADD COLUMN "lob_memo" text;--> statement-breakpoint
ALTER TABLE "mail_campaigns" ADD COLUMN "lob_payment" text;--> statement-breakpoint
CREATE UNIQUE INDEX "mail_campaigns_wp_code_idx" ON "mail_campaigns" USING btree ("wp_code");
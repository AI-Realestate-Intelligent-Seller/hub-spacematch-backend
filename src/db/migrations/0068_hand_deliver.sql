ALTER TABLE "mail_campaigns" ADD COLUMN "listing_id" text;--> statement-breakpoint
ALTER TABLE "mail_campaigns" ADD COLUMN "hand_miles" real;--> statement-breakpoint
ALTER TABLE "mail_campaigns" ADD COLUMN "printed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "mail_households" ADD COLUMN "stop" integer;--> statement-breakpoint
CREATE UNIQUE INDEX "mail_campaigns_listing_design_idx" ON "mail_campaigns" USING btree ("listing_id","design");
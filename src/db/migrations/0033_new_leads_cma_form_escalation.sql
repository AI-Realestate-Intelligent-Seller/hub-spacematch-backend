ALTER TABLE "form_submissions" ADD COLUMN "escalated_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "tracked_leads" ADD COLUMN "cma_request_id" text;--> statement-breakpoint
ALTER TABLE "tracked_leads" ADD COLUMN "cma_auto" text;
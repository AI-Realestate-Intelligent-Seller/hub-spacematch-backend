ALTER TABLE "form_submissions" ADD COLUMN "open_house_id" text;--> statement-breakpoint
ALTER TABLE "form_submissions" ADD COLUMN "signin_via" text;--> statement-breakpoint
ALTER TABLE "form_submissions" ADD COLUMN "check_code" text;--> statement-breakpoint
ALTER TABLE "open_houses" ADD COLUMN "signin_key" text;--> statement-breakpoint
ALTER TABLE "form_submissions" ADD CONSTRAINT "form_submissions_open_house_id_open_houses_id_fk" FOREIGN KEY ("open_house_id") REFERENCES "public"."open_houses"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "form_submissions_open_house_idx" ON "form_submissions" USING btree ("open_house_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "open_houses_signin_key_idx" ON "open_houses" USING btree ("signin_key");
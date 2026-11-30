CREATE TABLE "zillow_reports" (
	"id" text PRIMARY KEY NOT NULL,
	"address_key" text NOT NULL,
	"address" text NOT NULL,
	"day" date NOT NULL,
	"views" integer NOT NULL,
	"saves" integer NOT NULL,
	"external_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "zillow_reports" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE UNIQUE INDEX "zillow_reports_address_day_idx" ON "zillow_reports" USING btree ("address_key","day");--> statement-breakpoint
CREATE INDEX "zillow_reports_external_idx" ON "zillow_reports" USING btree ("external_id");
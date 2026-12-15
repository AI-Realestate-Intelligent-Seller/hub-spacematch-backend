CREATE TABLE "listing_changes" (
	"id" text PRIMARY KEY NOT NULL,
	"listing_id" text NOT NULL,
	"field" text NOT NULL,
	"old_value" text,
	"new_value" text,
	"source" text NOT NULL,
	"by_email" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "listing_changes" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "morning_reports" (
	"id" text PRIMARY KEY NOT NULL,
	"report_date" date NOT NULL,
	"window_start" timestamp with time zone NOT NULL,
	"window_end" timestamp with time zone NOT NULL,
	"data" jsonb NOT NULL,
	"counts" jsonb NOT NULL,
	"slack" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "morning_reports_reportDate_unique" UNIQUE("report_date")
);
--> statement-breakpoint
ALTER TABLE "morning_reports" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "listing_changes" ADD CONSTRAINT "listing_changes_listing_id_listings_id_fk" FOREIGN KEY ("listing_id") REFERENCES "public"."listings"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "listing_changes_created_idx" ON "listing_changes" USING btree ("created_at");
CREATE TABLE "growth_presence" (
	"email" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"niche" text,
	"instagram" text,
	"youtube" text,
	"links" jsonb,
	"zillow_reviews" integer,
	"zillow_verified" boolean DEFAULT false NOT NULL,
	"gbp_location" text,
	"gbp_title" text,
	"gbp_review_uri" text,
	"gbp_clicked_at" timestamp with time zone,
	"signals" jsonb,
	"score" jsonb,
	"total" integer,
	"history" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"checked_at" timestamp with time zone,
	"checking" boolean DEFAULT false NOT NULL,
	"requested_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "growth_presence" ENABLE ROW LEVEL SECURITY;
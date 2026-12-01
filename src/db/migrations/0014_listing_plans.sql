CREATE TABLE "listing_plans" (
	"id" text PRIMARY KEY NOT NULL,
	"listing_id" text NOT NULL,
	"status" text NOT NULL,
	"step" text,
	"neighborhood" text,
	"notes" text,
	"requested_by_email" text NOT NULL,
	"error" text,
	"builds" integer DEFAULT 0 NOT NULL,
	"facts" jsonb,
	"plan" jsonb,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "listing_plans" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "listing_plans" ADD CONSTRAINT "listing_plans_listing_id_listings_id_fk" FOREIGN KEY ("listing_id") REFERENCES "public"."listings"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "listing_plans_listing_idx" ON "listing_plans" USING btree ("listing_id");
CREATE TABLE "homes_emails" (
	"id" text PRIMARY KEY NOT NULL,
	"external_id" text NOT NULL,
	"kind" text NOT NULL,
	"listing_id" text,
	"status" text NOT NULL,
	"note" text NOT NULL,
	"at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "homes_emails" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "listing_metrics" ADD COLUMN "homes_views" integer;--> statement-breakpoint
ALTER TABLE "listing_metrics" ADD COLUMN "homes_favorites" integer;--> statement-breakpoint
ALTER TABLE "listings" ADD COLUMN "homes_page" jsonb;--> statement-breakpoint
ALTER TABLE "homes_emails" ADD CONSTRAINT "homes_emails_listing_id_listings_id_fk" FOREIGN KEY ("listing_id") REFERENCES "public"."listings"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "homes_emails_external_idx" ON "homes_emails" USING btree ("external_id");
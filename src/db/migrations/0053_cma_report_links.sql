CREATE TABLE "cma_report_links" (
	"id" text PRIMARY KEY NOT NULL,
	"listing_id" text NOT NULL,
	"token" text NOT NULL,
	"opens" integer DEFAULT 0 NOT NULL,
	"first_opened_at" timestamp with time zone,
	"last_opened_at" timestamp with time zone,
	"created_by_email" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cma_report_links_listingId_unique" UNIQUE("listing_id"),
	CONSTRAINT "cma_report_links_token_unique" UNIQUE("token")
);
--> statement-breakpoint
ALTER TABLE "cma_report_links" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "cma_report_links" ADD CONSTRAINT "cma_report_links_listing_id_listings_id_fk" FOREIGN KEY ("listing_id") REFERENCES "public"."listings"("id") ON DELETE cascade ON UPDATE no action;
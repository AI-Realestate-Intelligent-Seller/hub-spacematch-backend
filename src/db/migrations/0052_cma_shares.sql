CREATE TABLE "cma_shares" (
	"id" text PRIMARY KEY NOT NULL,
	"listing_id" text NOT NULL,
	"email" text NOT NULL,
	"name" text NOT NULL,
	"shared_by_email" text NOT NULL,
	"shared_by_name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "cma_shares" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "cma_shares" ADD CONSTRAINT "cma_shares_listing_id_listings_id_fk" FOREIGN KEY ("listing_id") REFERENCES "public"."listings"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "cma_shares_listing_email_idx" ON "cma_shares" USING btree ("listing_id","email");--> statement-breakpoint
CREATE INDEX "cma_shares_email_idx" ON "cma_shares" USING btree ("email");
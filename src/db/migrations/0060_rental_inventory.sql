CREATE TABLE "rental_inventory_sources" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"neighborhood" text NOT NULL,
	"website" text NOT NULL,
	"website_key" text NOT NULL,
	"added_by_user_id" text,
	"added_by_email" text NOT NULL,
	"added_by_name" text NOT NULL,
	"units" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"checked_at" timestamp with time zone,
	"attempt_at" timestamp with time zone,
	"running" boolean DEFAULT false NOT NULL,
	"error" text,
	"failed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "rental_inventory_sources" ADD CONSTRAINT "rental_inventory_sources_added_by_user_id_users_id_fk" FOREIGN KEY ("added_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "rental_inventory_sources_website_key" ON "rental_inventory_sources" USING btree ("website_key");
--> statement-breakpoint
ALTER TABLE "rental_inventory_sources" ENABLE ROW LEVEL SECURITY;

CREATE TABLE "mls_closed_sales" (
	"listing_id" text PRIMARY KEY NOT NULL,
	"close_date" date NOT NULL,
	"close_price" bigint,
	"list_agent_id" text,
	"co_list_agent_id" text,
	"buyer_agent_id" text,
	"co_buyer_agent_id" text,
	"address" text,
	"city" text,
	"zip" text,
	"property_type" text,
	"modified_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "mls_closed_sales" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "mred_agent_id" text;--> statement-breakpoint
CREATE INDEX "mls_closed_sales_list_agent_idx" ON "mls_closed_sales" USING btree ("list_agent_id","close_date");--> statement-breakpoint
CREATE INDEX "mls_closed_sales_co_list_agent_idx" ON "mls_closed_sales" USING btree ("co_list_agent_id","close_date");--> statement-breakpoint
CREATE INDEX "mls_closed_sales_buyer_agent_idx" ON "mls_closed_sales" USING btree ("buyer_agent_id","close_date");--> statement-breakpoint
CREATE INDEX "mls_closed_sales_co_buyer_agent_idx" ON "mls_closed_sales" USING btree ("co_buyer_agent_id","close_date");
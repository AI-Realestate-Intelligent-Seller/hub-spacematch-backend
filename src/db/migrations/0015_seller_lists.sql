CREATE TABLE "seller_list_orders" (
	"id" text PRIMARY KEY NOT NULL,
	"code" text NOT NULL,
	"agent_email" text NOT NULL,
	"agent_name" text NOT NULL,
	"ordered_by_email" text NOT NULL,
	"zips" jsonb NOT NULL,
	"buildings" jsonb,
	"filters" jsonb NOT NULL,
	"status" text NOT NULL,
	"status_note" text,
	"source" text DEFAULT 'cook-county' NOT NULL,
	"free" boolean DEFAULT false NOT NULL,
	"homes" integer,
	"summary" jsonb,
	"files" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"price" integer,
	"payment" jsonb,
	"attempts" integer DEFAULT 0 NOT NULL,
	"queued_at" timestamp with time zone,
	"picked_up_at" timestamp with time zone,
	"delivered_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "seller_list_orders" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE UNIQUE INDEX "seller_list_orders_code_idx" ON "seller_list_orders" USING btree ("code");--> statement-breakpoint
CREATE INDEX "seller_list_orders_agent_idx" ON "seller_list_orders" USING btree ("agent_email","created_at");--> statement-breakpoint
CREATE INDEX "seller_list_orders_status_idx" ON "seller_list_orders" USING btree ("status");
CREATE TABLE "dotloop_connections" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text,
	"email" text NOT NULL,
	"access_token" text NOT NULL,
	"refresh_token" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"scope" text DEFAULT '' NOT NULL,
	"account_id" integer NOT NULL,
	"account_label" text NOT NULL,
	"profile_id" integer,
	"profile_name" text,
	"enabled" boolean DEFAULT true NOT NULL,
	"loop_count" integer DEFAULT 0 NOT NULL,
	"last_sync_at" timestamp with time zone,
	"sync_requested_at" timestamp with time zone,
	"last_error" text,
	"last_error_at" timestamp with time zone,
	"needs_reconnect" boolean DEFAULT false NOT NULL,
	"connected_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "dotloop_connections" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "dotloop_loops" (
	"id" text PRIMARY KEY NOT NULL,
	"agent_email" text NOT NULL,
	"loop_id" integer NOT NULL,
	"profile_id" integer NOT NULL,
	"name" text NOT NULL,
	"status" text,
	"transaction_type" text,
	"loop_url" text,
	"street" text,
	"city" text,
	"state" text,
	"zip" text,
	"mls_number" text,
	"price" text,
	"closing_date" timestamp with time zone,
	"listing_date" timestamp with time zone,
	"expiration_date" timestamp with time zone,
	"total_tasks" integer DEFAULT 0 NOT NULL,
	"completed_tasks" integer DEFAULT 0 NOT NULL,
	"open_tasks" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"dotloop_updated_at" timestamp with time zone,
	"synced_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "dotloop_loops" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "dotloop_connections" ADD CONSTRAINT "dotloop_connections_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "dotloop_connections_email_idx" ON "dotloop_connections" USING btree ("email");--> statement-breakpoint
CREATE INDEX "dotloop_loops_agent_idx" ON "dotloop_loops" USING btree ("agent_email");--> statement-breakpoint
CREATE INDEX "dotloop_loops_street_idx" ON "dotloop_loops" USING btree ("street");
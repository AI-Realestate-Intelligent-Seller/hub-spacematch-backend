-- Canva / Zenlist / Giraffe360 connections: what Settings shows, no tokens (those are sealed in accounts, closed to
-- Kohda's database tool since 0047). Only adds: a table, its row security, foreign key and index.
CREATE TABLE "connected_apps" (
	"id" text PRIMARY KEY NOT NULL,
	"provider" text NOT NULL,
	"user_id" text NOT NULL,
	"email" text NOT NULL,
	"account_id" text,
	"account_label" text NOT NULL,
	"needs_reconnect" boolean DEFAULT false NOT NULL,
	"last_error" text,
	"last_error_at" timestamp with time zone,
	"connected_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "connected_apps" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "connected_apps" ADD CONSTRAINT "connected_apps_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "connected_apps_provider_user_idx" ON "connected_apps" USING btree ("provider","user_id");
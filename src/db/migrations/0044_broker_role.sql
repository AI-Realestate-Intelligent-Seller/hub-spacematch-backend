CREATE TYPE "public"."broker_link_status" AS ENUM('pending', 'active');--> statement-breakpoint
ALTER TYPE "public"."user_role" ADD VALUE 'broker';--> statement-breakpoint
ALTER TABLE "user_invitations" ADD COLUMN "broker_id" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "broker_id" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "broker_status" "broker_link_status";--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "brokerage_name" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "brokerage_phone" text;--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_broker_id_users_id_fk" FOREIGN KEY ("broker_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "users_broker_idx" ON "users" USING btree ("broker_id");
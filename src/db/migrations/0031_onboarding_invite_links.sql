CREATE TYPE "public"."access_link_purpose" AS ENUM('invite', 'reset');--> statement-breakpoint
CREATE TABLE "user_access_links" (
	"id" text PRIMARY KEY NOT NULL,
	"email" text NOT NULL,
	"purpose" "access_link_purpose" NOT NULL,
	"token_hash" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_access_links_tokenHash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
ALTER TABLE "user_access_links" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "user_invitations" ADD COLUMN "name" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "onboarded_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "tour_completed_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "user_access_links_email_idx" ON "user_access_links" USING btree ("email");--> statement-breakpoint
-- Everyone already on the Hub has finished onboarding: only people who join from now on see the details step and the tour.
UPDATE "users" SET "onboarded_at" = now(), "tour_completed_at" = now();

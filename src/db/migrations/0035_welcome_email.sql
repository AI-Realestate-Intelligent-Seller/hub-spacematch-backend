ALTER TABLE "users" ADD COLUMN "welcome_sent_at" timestamp with time zone;--> statement-breakpoint
-- People who already signed in before this change have joined: no welcome email for them.
UPDATE "users" SET "welcome_sent_at" = now() WHERE "last_login_at" IS NOT NULL;

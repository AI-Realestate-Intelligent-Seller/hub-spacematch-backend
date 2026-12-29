ALTER TABLE "notification_prefs" ADD COLUMN "last_enabled_at" timestamp with time zone;--> statement-breakpoint
-- People with notifications on now: start from the newest device they turned on. Earlier on/off history was never stored.
INSERT INTO "notification_prefs" ("user_email", "last_enabled_at")
SELECT lower("user_email"), max("created_at") FROM "push_subscriptions" GROUP BY lower("user_email")
ON CONFLICT ("user_email") DO UPDATE SET "last_enabled_at" = excluded."last_enabled_at";

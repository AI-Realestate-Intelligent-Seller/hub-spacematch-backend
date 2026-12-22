ALTER TABLE "coding_tasks" ADD COLUMN "target_repo" text;--> statement-breakpoint
ALTER TABLE "coding_tasks" ADD COLUMN "target_branch" text;--> statement-breakpoint
ALTER TABLE "coding_tasks" ADD COLUMN "owner_user_id" text;--> statement-breakpoint
ALTER TABLE "slack_threads" ADD COLUMN "repo" text;
CREATE TABLE "slack_threads" (
	"id" text PRIMARY KEY NOT NULL,
	"channel" text NOT NULL,
	"thread_ts" text NOT NULL,
	"requested_by" text NOT NULL,
	"slack_user" text NOT NULL,
	"title" text NOT NULL,
	"details" text NOT NULL,
	"done_when" text,
	"shot_keys" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"state" text DEFAULT 'planning' NOT NULL,
	"session_id" text,
	"plan_file" text,
	"plan" text,
	"error" text,
	"task_id" text,
	"status_ts" text,
	"plan_ts" text,
	"last_news" text,
	"locked_until" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "slack_threads" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE UNIQUE INDEX "slack_threads_thread_idx" ON "slack_threads" USING btree ("channel","thread_ts");--> statement-breakpoint
CREATE INDEX "slack_threads_state_idx" ON "slack_threads" USING btree ("state");--> statement-breakpoint
CREATE INDEX "slack_threads_task_idx" ON "slack_threads" USING btree ("task_id");
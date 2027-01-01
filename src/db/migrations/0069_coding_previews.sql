CREATE TABLE "coding_preview_files" (
	"task_id" text NOT NULL,
	"name" text NOT NULL,
	"type" text NOT NULL,
	"content" "bytea" NOT NULL,
	CONSTRAINT "coding_preview_files_task_id_name_pk" PRIMARY KEY("task_id","name")
);
--> statement-breakpoint
ALTER TABLE "coding_preview_files" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "coding_previews" (
	"task_id" text PRIMARY KEY NOT NULL,
	"pages" jsonb NOT NULL,
	"token" text,
	"expires_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "coding_previews_token_unique" UNIQUE("token")
);
--> statement-breakpoint
ALTER TABLE "coding_previews" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "coding_preview_files" ADD CONSTRAINT "coding_preview_files_task_id_coding_previews_task_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."coding_previews"("task_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "coding_previews" ADD CONSTRAINT "coding_previews_task_id_coding_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."coding_tasks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
-- The links' tokens: not for Kohda's database tool (new tables are open to it by default, see 0047).
REVOKE ALL ON TABLE "coding_previews", "coding_preview_files" FROM kohda_admin;

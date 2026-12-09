CREATE TABLE "form_prefills" (
	"id" text PRIMARY KEY NOT NULL,
	"form_id" text NOT NULL,
	"answers" jsonb NOT NULL,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "form_prefills" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "form_prefills" ADD CONSTRAINT "form_prefills_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
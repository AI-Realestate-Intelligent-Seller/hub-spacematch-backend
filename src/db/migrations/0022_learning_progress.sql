CREATE TABLE "learning_progress" (
	"email" text NOT NULL,
	"program" text NOT NULL,
	"name" text NOT NULL,
	"data" jsonb NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "learning_progress_email_program_pk" PRIMARY KEY("email","program")
);
--> statement-breakpoint
ALTER TABLE "learning_progress" ENABLE ROW LEVEL SECURITY;
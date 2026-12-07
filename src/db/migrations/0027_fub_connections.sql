CREATE TABLE "fub_connections" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text,
	"email" text NOT NULL,
	"api_key" text NOT NULL,
	"key_hint" text NOT NULL,
	"account_label" text NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"pushed_count" integer DEFAULT 0 NOT NULL,
	"last_push_at" timestamp with time zone,
	"last_error" text,
	"last_error_at" timestamp with time zone,
	"connected_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "fub_connections" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "fub_pushes" (
	"submission_id" text PRIMARY KEY NOT NULL,
	"agent_email" text NOT NULL,
	"status" text NOT NULL,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "fub_pushes" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "fub_connections" ADD CONSTRAINT "fub_connections_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "fub_connections_email_idx" ON "fub_connections" USING btree ("email");--> statement-breakpoint
CREATE INDEX "fub_pushes_agent_idx" ON "fub_pushes" USING btree ("agent_email","created_at");
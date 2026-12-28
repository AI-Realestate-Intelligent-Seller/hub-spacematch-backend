CREATE TABLE "rezen_connections" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text,
	"email" text NOT NULL,
	"api_key" text NOT NULL,
	"key_hint" text NOT NULL,
	"account_label" text NOT NULL,
	"connected_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "rezen_connections" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "rezen_connections" ADD CONSTRAINT "rezen_connections_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "rezen_connections_email_idx" ON "rezen_connections" USING btree ("email");
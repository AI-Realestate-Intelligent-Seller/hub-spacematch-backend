CREATE TABLE "drive_connections" (
	"id" text PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"user_email" text NOT NULL,
	"google_email" text NOT NULL,
	"refresh_token" text NOT NULL,
	"scope" text NOT NULL,
	"connected_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "drive_connections" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE UNIQUE INDEX "drive_connections_kind_user_idx" ON "drive_connections" USING btree ("kind","user_email");
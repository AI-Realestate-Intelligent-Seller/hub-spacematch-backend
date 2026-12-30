CREATE TABLE "daily_client_snapshots" (
	"agent_email" text PRIMARY KEY NOT NULL,
	"agent_name" text NOT NULL,
	"lofty_user_id" integer,
	"day" date,
	"data" jsonb,
	"picks" jsonb,
	"updated_at" timestamp with time zone,
	"attempted_at" timestamp with time zone,
	"error" text
);
--> statement-breakpoint
ALTER TABLE "daily_client_snapshots" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "daily_client_touches" (
	"agent_email" text NOT NULL,
	"lead_id" text NOT NULL,
	"last_shown_at" timestamp with time zone,
	"last_done_at" timestamp with time zone,
	"last_done_day" date,
	CONSTRAINT "daily_client_touches_agent_email_lead_id_pk" PRIMARY KEY("agent_email","lead_id")
);
--> statement-breakpoint
ALTER TABLE "daily_client_touches" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "hot_sheets" (
	"day" date PRIMARY KEY NOT NULL,
	"window_start" timestamp with time zone NOT NULL,
	"window_end" timestamp with time zone NOT NULL,
	"zips" text[] DEFAULT '{}' NOT NULL,
	"rows" jsonb NOT NULL,
	"pulled_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "hot_sheets" ENABLE ROW LEVEL SECURITY;
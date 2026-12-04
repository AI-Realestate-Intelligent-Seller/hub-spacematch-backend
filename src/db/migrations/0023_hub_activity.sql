CREATE TABLE "hub_activity" (
	"email" text NOT NULL,
	"day" text NOT NULL,
	"area" text NOT NULL,
	"count" integer DEFAULT 1 NOT NULL,
	"first_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hub_activity_email_day_area_pk" PRIMARY KEY("email","day","area")
);
--> statement-breakpoint
ALTER TABLE "hub_activity" ENABLE ROW LEVEL SECURITY;
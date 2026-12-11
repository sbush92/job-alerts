CREATE TABLE "alert" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"watch_id" uuid NOT NULL,
	"posting_key" text NOT NULL,
	"matched_keywords" text[] DEFAULT '{}'::text[] NOT NULL,
	"sent_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "alert_watch_id_posting_key_unique" UNIQUE("watch_id","posting_key")
);
--> statement-breakpoint
CREATE TABLE "posting" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"watch_id" uuid NOT NULL,
	"key" text NOT NULL,
	"title" text NOT NULL,
	"url" text NOT NULL,
	"first_seen_at" timestamp with time zone NOT NULL,
	"last_seen_at" timestamp with time zone NOT NULL,
	CONSTRAINT "posting_watch_id_key_unique" UNIQUE("watch_id","key")
);
--> statement-breakpoint
ALTER TABLE "watch" ADD COLUMN "status" text DEFAULT 'ok' NOT NULL;--> statement-breakpoint
ALTER TABLE "watch" ADD COLUMN "baselined_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "watch" ADD COLUMN "last_checked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "watch" ADD COLUMN "last_succeeded_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "watch" ADD COLUMN "last_changed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "watch" ADD COLUMN "last_posting_count" integer;--> statement-breakpoint
ALTER TABLE "watch" ADD COLUMN "consecutive_failures" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "watch" ADD COLUMN "last_error" text;--> statement-breakpoint
ALTER TABLE "alert" ADD CONSTRAINT "alert_watch_id_watch_id_fk" FOREIGN KEY ("watch_id") REFERENCES "public"."watch"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "alert" ADD CONSTRAINT "alert_posting_fk" FOREIGN KEY ("watch_id","posting_key") REFERENCES "public"."posting"("watch_id","key") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "posting" ADD CONSTRAINT "posting_watch_id_watch_id_fk" FOREIGN KEY ("watch_id") REFERENCES "public"."watch"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "watch" ADD CONSTRAINT "watch_status_check" CHECK ("watch"."status" in ('ok', 'failing', 'empty'));
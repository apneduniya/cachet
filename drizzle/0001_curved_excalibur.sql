CREATE TABLE "generation_skip" (
	"id" text PRIMARY KEY NOT NULL,
	"participant_id" text NOT NULL,
	"reason" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "generation_skip_participant_unique" UNIQUE("participant_id")
);
--> statement-breakpoint
ALTER TABLE "event" ADD COLUMN "last_dry_run_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "generation_skip" ADD CONSTRAINT "generation_skip_participant_id_participant_id_fk" FOREIGN KEY ("participant_id") REFERENCES "public"."participant"("id") ON DELETE cascade ON UPDATE no action;
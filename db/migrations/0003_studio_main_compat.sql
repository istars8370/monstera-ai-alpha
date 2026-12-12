CREATE TABLE "studio_drafts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"state" varchar(24) DEFAULT 'DRAFT' NOT NULL,
	"brief" jsonb NOT NULL,
	"content" jsonb NOT NULL,
	"checks" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "studio_drafts_revision_positive" CHECK ("studio_drafts"."revision" >= 1),
	CONSTRAINT "studio_drafts_state_allowed" CHECK ("studio_drafts"."state" IN ('DRAFT', 'REVIEW_REQUIRED', 'APPROVED', 'EXPORTED'))
);
--> statement-breakpoint
CREATE TABLE "studio_jobs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"ledger_id" uuid NOT NULL,
	"modality" varchar(16) NOT NULL,
	"model" varchar(512) NOT NULL,
	"status" varchar(16) DEFAULT 'queued' NOT NULL,
	"provider_job_id" varchar(512),
	"prompt" text,
	"max_tokens" integer,
	"attempt_count" integer DEFAULT 0 NOT NULL,
	"max_attempts" integer DEFAULT 3 NOT NULL,
	"lease_token" uuid,
	"lease_until" timestamp with time zone,
	"started_at" timestamp with time zone,
	"last_error_code" varchar(96),
	"result_text" text,
	"usage_in_tokens" integer,
	"usage_out_tokens" integer,
	"result_draft_id" uuid,
	"execution_mode" varchar(16) DEFAULT 'mock' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	CONSTRAINT "studio_jobs_attempts_valid" CHECK ("studio_jobs"."attempt_count" >= 0 AND "studio_jobs"."max_attempts" BETWEEN 1 AND 5 AND "studio_jobs"."attempt_count" <= "studio_jobs"."max_attempts"),
	CONSTRAINT "studio_jobs_mock_only" CHECK ("studio_jobs"."execution_mode" = 'mock'),
	CONSTRAINT "studio_jobs_token_limits" CHECK (("studio_jobs"."max_tokens" IS NULL OR "studio_jobs"."max_tokens" BETWEEN 1 AND 16384) AND ("studio_jobs"."usage_in_tokens" IS NULL OR "studio_jobs"."usage_in_tokens" >= 0) AND ("studio_jobs"."usage_out_tokens" IS NULL OR "studio_jobs"."usage_out_tokens" >= 0)),
	CONSTRAINT "studio_jobs_modality_allowed" CHECK ("studio_jobs"."modality" IN ('text','image','video','audio')),
	CONSTRAINT "studio_jobs_status_allowed" CHECK ("studio_jobs"."status" IN ('queued','running','succeeded','failed','reclaimed'))
);
--> statement-breakpoint
CREATE TABLE "studio_orders" (
	"order_id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"service" varchar(128) NOT NULL,
	"price_krw" integer DEFAULT 0 NOT NULL,
	"paid_krw" integer DEFAULT 0 NOT NULL,
	"cash_cost_krw" integer DEFAULT 0 NOT NULL,
	"labor_minutes" integer DEFAULT 0 NOT NULL,
	"labor_rate_krw" integer DEFAULT 0 NOT NULL,
	"labor_cost_krw" integer DEFAULT 0 NOT NULL,
	"fee_krw" integer DEFAULT 0 NOT NULL,
	"revisions" integer DEFAULT 0 NOT NULL,
	"refund_krw" integer DEFAULT 0 NOT NULL,
	"contribution_krw" integer DEFAULT 0 NOT NULL,
	"external_customer_flag" boolean DEFAULT false NOT NULL,
	"rights_checked" boolean DEFAULT false NOT NULL,
	"delivery_accepted" boolean DEFAULT false NOT NULL,
	"conflict_declared" boolean DEFAULT false NOT NULL,
	"consent_recorded" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "studio_orders_revision_positive" CHECK ("studio_orders"."revision" >= 1),
	CONSTRAINT "studio_orders_money_nonnegative" CHECK (
    "studio_orders"."price_krw" >= 0 AND "studio_orders"."paid_krw" >= 0 AND "studio_orders"."cash_cost_krw" >= 0
    AND "studio_orders"."labor_rate_krw" >= 0 AND "studio_orders"."labor_cost_krw" >= 0
    AND "studio_orders"."fee_krw" >= 0 AND "studio_orders"."refund_krw" >= 0),
	CONSTRAINT "studio_orders_minutes_revisions_nonnegative" CHECK ("studio_orders"."labor_minutes" >= 0 AND "studio_orders"."revisions" >= 0),
	CONSTRAINT "studio_orders_refund_within_paid" CHECK ("studio_orders"."refund_krw" <= "studio_orders"."paid_krw"),
	CONSTRAINT "studio_orders_paid_within_price" CHECK ("studio_orders"."paid_krw" <= "studio_orders"."price_krw")
);
--> statement-breakpoint
ALTER TABLE "credits" ADD COLUMN "text_balance" integer GENERATED ALWAYS AS ("balance") STORED;--> statement-breakpoint
ALTER TABLE "credits" ADD COLUMN "text_reserved" integer GENERATED ALWAYS AS ("reserved") STORED;--> statement-breakpoint
ALTER TABLE "credits" ADD COLUMN "image_balance" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "credits" ADD COLUMN "image_reserved" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "credits" ADD COLUMN "video_balance" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "credits" ADD COLUMN "video_reserved" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "usage_ledger" ADD COLUMN "modality" varchar(16) DEFAULT 'text' NOT NULL;--> statement-breakpoint
ALTER TABLE "wallet_grants" ADD COLUMN "text_granted" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "wallet_grants" ADD COLUMN "image_granted" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "wallet_grants" ADD COLUMN "video_granted" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "wallet_grants" ADD COLUMN "created_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "studio_drafts" ADD CONSTRAINT "studio_drafts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "studio_jobs" ADD CONSTRAINT "studio_jobs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "studio_jobs" ADD CONSTRAINT "studio_jobs_ledger_id_usage_ledger_id_fk" FOREIGN KEY ("ledger_id") REFERENCES "public"."usage_ledger"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "studio_jobs" ADD CONSTRAINT "studio_jobs_result_draft_id_studio_drafts_id_fk" FOREIGN KEY ("result_draft_id") REFERENCES "public"."studio_drafts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "studio_orders" ADD CONSTRAINT "studio_orders_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "studio_drafts_owner_updated_idx" ON "studio_drafts" USING btree ("user_id","updated_at");--> statement-breakpoint
CREATE INDEX "studio_jobs_status_created_idx" ON "studio_jobs" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "studio_jobs_owner_created_idx" ON "studio_jobs" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "studio_jobs_lease_idx" ON "studio_jobs" USING btree ("status","lease_until");--> statement-breakpoint
CREATE UNIQUE INDEX "studio_jobs_ledger_id_unique" ON "studio_jobs" USING btree ("ledger_id");--> statement-breakpoint
CREATE INDEX "studio_orders_owner_updated_idx" ON "studio_orders" USING btree ("user_id","updated_at");--> statement-breakpoint
ALTER TABLE "credits" ADD CONSTRAINT "credits_modalities_nonnegative" CHECK ("credits"."image_balance" >= 0 AND "credits"."image_reserved" >= 0 AND "credits"."video_balance" >= 0 AND "credits"."video_reserved" >= 0);--> statement-breakpoint
ALTER TABLE "usage_ledger" ADD CONSTRAINT "usage_ledger_modality_allowed" CHECK ("usage_ledger"."modality" IN ('text','image','video','audio'));--> statement-breakpoint
ALTER TABLE "wallet_grants" ADD CONSTRAINT "wallet_grants_nonnegative" CHECK ("wallet_grants"."text_granted" >= 0 AND "wallet_grants"."image_granted" >= 0 AND "wallet_grants"."video_granted" >= 0);
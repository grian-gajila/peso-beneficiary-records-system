CREATE TABLE "login_attempts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"username" varchar(64) NOT NULL,
	"user_id" uuid,
	"success" boolean NOT NULL,
	"reason" varchar(64),
	"attempted_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"username" varchar(64) NOT NULL,
	"full_name" varchar(200) NOT NULL,
	"password_hash" text NOT NULL,
	"role" varchar(16) DEFAULT 'staff' NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"failed_attempts" integer DEFAULT 0 NOT NULL,
	"locked_until" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "users_username_unique" UNIQUE("username"),
	CONSTRAINT "users_role_chk" CHECK ("users"."role" IN ('admin','staff'))
);
--> statement-breakpoint
CREATE TABLE "import_batches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"program" varchar(8) NOT NULL,
	"source_type" varchar(8) NOT NULL,
	"file_name" varchar(260),
	"file_sha256" varchar(64),
	"sheet_name" varchar(200),
	"mapping" jsonb,
	"mode" varchar(8) DEFAULT 'atomic' NOT NULL,
	"status" varchar(16) DEFAULT 'staged' NOT NULL,
	"totals" jsonb,
	"imported_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"committed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "import_rows" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"batch_id" uuid NOT NULL,
	"source_row_number" integer NOT NULL,
	"classification" varchar(16) NOT NULL,
	"message" text,
	"raw" jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "aics_details" (
	"record_id" uuid PRIMARY KEY NOT NULL,
	"household_member_count" integer,
	"occupation" varchar(150),
	"salary" numeric(12, 2),
	"relationship_to_beneficiary" varchar(64),
	"beneficiary_last_name" varchar(100),
	"beneficiary_first_name" varchar(100),
	"beneficiary_middle_name" varchar(100),
	"beneficiary_extension_name" varchar(20),
	"beneficiary_birthdate" date,
	"beneficiary_sex" varchar(10),
	"beneficiary_civil_status" varchar(20),
	CONSTRAINT "aics_members_chk" CHECK ("aics_details"."household_member_count" IS NULL OR "aics_details"."household_member_count" >= 0),
	CONSTRAINT "aics_salary_chk" CHECK ("aics_details"."salary" IS NULL OR "aics_details"."salary" >= 0)
);
--> statement-breakpoint
CREATE TABLE "aics_family_members" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"record_id" uuid NOT NULL,
	"last_name" varchar(100),
	"first_name" varchar(100),
	"middle_name" varchar(100),
	"extension_name" varchar(20),
	"birthdate" date,
	"sex" varchar(10),
	"civil_status" varchar(20),
	"relationship" varchar(64)
);
--> statement-breakpoint
CREATE TABLE "beneficiary_records" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"program" varchar(8) NOT NULL,
	"import_batch_id" uuid NOT NULL,
	"source_row_number" integer NOT NULL,
	"row_fingerprint" varchar(64) NOT NULL,
	"record_date" date,
	"last_name" varchar(100) NOT NULL,
	"first_name" varchar(100) NOT NULL,
	"middle_name" varchar(100),
	"extension_name" varchar(20),
	"last_name_norm" varchar(100) NOT NULL,
	"first_name_norm" varchar(100) NOT NULL,
	"full_name_norm" varchar(320) NOT NULL,
	"birthdate" date,
	"sex" varchar(10),
	"civil_status" varchar(20),
	"region" varchar(100),
	"province" varchar(100),
	"city_municipality" varchar(100),
	"barangay" varchar(100),
	"district" varchar(100),
	"street_purok" varchar(200),
	"contact_number" varchar(32),
	"contact_number_norm" varchar(32),
	"raw" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "records_fingerprint_uq" UNIQUE("program","row_fingerprint"),
	CONSTRAINT "records_program_chk" CHECK ("beneficiary_records"."program" IN ('AICS','TUPAD')),
	CONSTRAINT "records_sex_chk" CHECK ("beneficiary_records"."sex" IS NULL OR "beneficiary_records"."sex" IN ('male','female'))
);
--> statement-breakpoint
CREATE TABLE "tupad_details" (
	"record_id" uuid PRIMARY KEY NOT NULL,
	"id_type" varchar(64),
	"id_number_encrypted" text,
	"id_number_hash" varchar(64),
	"epayment_account_encrypted" text,
	"beneficiary_type" varchar(100),
	"occupation" varchar(150),
	"average_monthly_income" numeric(12, 2),
	"dependent_raw" text,
	"relationship_to_dependent_raw" text,
	"wants_wage_or_self_employment" varchar(1),
	"skills_training_needed" text,
	CONSTRAINT "tupad_pref_chk" CHECK ("tupad_details"."wants_wage_or_self_employment" IS NULL OR "tupad_details"."wants_wage_or_self_employment" IN ('Y','N')),
	CONSTRAINT "tupad_income_chk" CHECK ("tupad_details"."average_monthly_income" IS NULL OR "tupad_details"."average_monthly_income" >= 0)
);
--> statement-breakpoint
CREATE TABLE "audit_logs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid,
	"action" varchar(64) NOT NULL,
	"entity_type" varchar(64),
	"entity_id" uuid,
	"result" varchar(16) NOT NULL,
	"details" jsonb,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "backup_logs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" varchar(16) NOT NULL,
	"file_path" text NOT NULL,
	"sha256" varchar(64),
	"size_bytes" integer,
	"result" varchar(16) NOT NULL,
	"error" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "system_settings" (
	"key" varchar(100) PRIMARY KEY NOT NULL,
	"value" jsonb NOT NULL,
	"updated_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "login_attempts" ADD CONSTRAINT "login_attempts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_batches" ADD CONSTRAINT "import_batches_imported_by_users_id_fk" FOREIGN KEY ("imported_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_rows" ADD CONSTRAINT "import_rows_batch_id_import_batches_id_fk" FOREIGN KEY ("batch_id") REFERENCES "public"."import_batches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "aics_details" ADD CONSTRAINT "aics_details_record_id_beneficiary_records_id_fk" FOREIGN KEY ("record_id") REFERENCES "public"."beneficiary_records"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "aics_family_members" ADD CONSTRAINT "aics_family_members_record_id_beneficiary_records_id_fk" FOREIGN KEY ("record_id") REFERENCES "public"."beneficiary_records"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "beneficiary_records" ADD CONSTRAINT "beneficiary_records_import_batch_id_import_batches_id_fk" FOREIGN KEY ("import_batch_id") REFERENCES "public"."import_batches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tupad_details" ADD CONSTRAINT "tupad_details_record_id_beneficiary_records_id_fk" FOREIGN KEY ("record_id") REFERENCES "public"."beneficiary_records"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "backup_logs" ADD CONSTRAINT "backup_logs_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "system_settings" ADD CONSTRAINT "system_settings_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "login_attempts_username_idx" ON "login_attempts" USING btree ("username","attempted_at");--> statement-breakpoint
CREATE INDEX "import_batches_hash_idx" ON "import_batches" USING btree ("file_sha256");--> statement-breakpoint
CREATE INDEX "import_rows_batch_idx" ON "import_rows" USING btree ("batch_id","source_row_number");--> statement-breakpoint
CREATE INDEX "aics_family_record_idx" ON "aics_family_members" USING btree ("record_id");--> statement-breakpoint
CREATE INDEX "records_name_idx" ON "beneficiary_records" USING btree ("last_name_norm","first_name_norm");--> statement-breakpoint
CREATE INDEX "records_fullname_idx" ON "beneficiary_records" USING btree ("full_name_norm");--> statement-breakpoint
CREATE INDEX "records_birthdate_idx" ON "beneficiary_records" USING btree ("birthdate");--> statement-breakpoint
CREATE INDEX "records_program_date_idx" ON "beneficiary_records" USING btree ("program","record_date");--> statement-breakpoint
CREATE INDEX "records_locality_idx" ON "beneficiary_records" USING btree ("city_municipality","barangay");--> statement-breakpoint
CREATE INDEX "records_contact_idx" ON "beneficiary_records" USING btree ("contact_number_norm");--> statement-breakpoint
CREATE INDEX "records_batch_idx" ON "beneficiary_records" USING btree ("import_batch_id");--> statement-breakpoint
CREATE INDEX "tupad_id_hash_idx" ON "tupad_details" USING btree ("id_type","id_number_hash");--> statement-breakpoint
CREATE INDEX "audit_logs_time_idx" ON "audit_logs" USING btree ("occurred_at");--> statement-breakpoint
CREATE INDEX "audit_logs_entity_idx" ON "audit_logs" USING btree ("entity_type","entity_id");
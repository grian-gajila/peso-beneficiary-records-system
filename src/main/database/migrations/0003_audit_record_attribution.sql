ALTER TABLE "beneficiary_records" ADD COLUMN "created_by" uuid;--> statement-breakpoint
ALTER TABLE "beneficiary_records" ADD COLUMN "updated_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "beneficiary_records" ADD COLUMN "updated_by" uuid;--> statement-breakpoint
UPDATE "beneficiary_records" AS "records"
SET "created_by" = "batches"."imported_by"
FROM "import_batches" AS "batches"
WHERE "records"."import_batch_id" = "batches"."id"
  AND "records"."created_by" IS NULL
  AND "batches"."imported_by" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "beneficiary_records" ADD CONSTRAINT "beneficiary_records_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "beneficiary_records" ADD CONSTRAINT "beneficiary_records_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
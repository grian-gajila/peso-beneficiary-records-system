ALTER TABLE "beneficiary_records" DROP CONSTRAINT "records_program_chk";--> statement-breakpoint
ALTER TABLE "import_batches" ALTER COLUMN "program" SET DATA TYPE varchar(32);--> statement-breakpoint
ALTER TABLE "beneficiary_records" ALTER COLUMN "program" SET DATA TYPE varchar(32);--> statement-breakpoint
ALTER TABLE "import_batches" ADD COLUMN "batch_number" varchar(32);--> statement-breakpoint
ALTER TABLE "beneficiary_records" ADD COLUMN "status" varchar(20) DEFAULT 'pending' NOT NULL;--> statement-breakpoint
ALTER TABLE "beneficiary_records" ADD CONSTRAINT "records_status_chk" CHECK ("beneficiary_records"."status" IN ('pending','under_review','approved','released','claimed','denied'));--> statement-breakpoint
ALTER TABLE "beneficiary_records" ADD CONSTRAINT "records_program_chk" CHECK ("beneficiary_records"."program" IN ('AICS','TUPAD','RECRUITMENT_ACTIVITY','LIVELIHOOD','EDUCATIONAL_ASSISTANCE'));
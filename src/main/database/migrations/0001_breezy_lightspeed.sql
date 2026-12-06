ALTER TABLE "beneficiary_records" DROP CONSTRAINT "records_fingerprint_uq";--> statement-breakpoint
ALTER TABLE "import_batches" ALTER COLUMN "mode" SET DEFAULT 'all';
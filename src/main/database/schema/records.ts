import { sql } from 'drizzle-orm';
import {
  check,
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  text,
  timestamp,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import { importBatches } from './import';
import { users } from './identity';

/**
 * One row per imported Excel row. No person registry: the same individual may
 * appear as several records (AICS and/or TUPAD); search shows them all.
 */
export const beneficiaryRecords = pgTable(
  'beneficiary_records',
  {
    id: uuid().primaryKey().defaultRandom(),
    program: varchar({ length: 32 }).notNull(),
    importBatchId: uuid()
      .notNull()
      .references(() => importBatches.id),
    sourceRowNumber: integer().notNull(),
    // sha256 of program + normalized key fields, retained as a similarity key.
    rowFingerprint: varchar({ length: 64 }).notNull(),

    recordDate: date(), // AICS "Date"; may be null for TUPAD
    status: varchar({ length: 20 }).notNull().default('pending'),
    createdBy: uuid().references(() => users.id, { onDelete: 'set null' }),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedBy: uuid().references(() => users.id, { onDelete: 'set null' }),
    lastName: varchar({ length: 100 }).notNull(),
    firstName: varchar({ length: 100 }).notNull(),
    middleName: varchar({ length: 100 }),
    extensionName: varchar({ length: 20 }),
    // Lower-case, accent/spacing-normalized copies used only for searching.
    lastNameNorm: varchar({ length: 100 }).notNull(),
    firstNameNorm: varchar({ length: 100 }).notNull(),
    fullNameNorm: varchar({ length: 320 }).notNull(),

    birthdate: date(),
    sex: varchar({ length: 10 }),
    civilStatus: varchar({ length: 20 }),

    region: varchar({ length: 100 }),
    province: varchar({ length: 100 }),
    cityMunicipality: varchar({ length: 100 }),
    barangay: varchar({ length: 100 }),
    district: varchar({ length: 100 }),
    streetPurok: varchar({ length: 200 }),

    contactNumber: varchar({ length: 32 }),
    contactNumberNorm: varchar({ length: 32 }),

    raw: jsonb().notNull(), // the original Excel row, preserved as imported
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check(
      'records_program_chk',
      sql`${t.program} IN ('AICS','TUPAD','RECRUITMENT_ACTIVITY','LIVELIHOOD','EDUCATIONAL_ASSISTANCE')`,
    ),
    check(
      'records_status_chk',
      sql`${t.status} IN ('pending','under_review','approved','released','claimed','denied')`,
    ),
    check(
      'records_sex_chk',
      sql`${t.sex} IS NULL OR ${t.sex} IN ('male','female')`,
    ),
    index('records_name_idx').on(t.lastNameNorm, t.firstNameNorm),
    index('records_fullname_idx').on(t.fullNameNorm),
    index('records_birthdate_idx').on(t.birthdate),
    index('records_program_date_idx').on(t.program, t.recordDate),
    index('records_locality_idx').on(t.cityMunicipality, t.barangay),
    index('records_contact_idx').on(t.contactNumberNorm),
    index('records_batch_idx').on(t.importBatchId),
  ],
);

/** AICS-only fields, including the separate beneficiary. */
export const aicsDetails = pgTable(
  'aics_details',
  {
    recordId: uuid()
      .primaryKey()
      .references(() => beneficiaryRecords.id, { onDelete: 'cascade' }),
    householdMemberCount: integer(),
    occupation: varchar({ length: 150 }),
    salary: numeric({ precision: 12, scale: 2 }),
    relationshipToBeneficiary: varchar({ length: 64 }),
    beneficiaryLastName: varchar({ length: 100 }),
    beneficiaryFirstName: varchar({ length: 100 }),
    beneficiaryMiddleName: varchar({ length: 100 }),
    beneficiaryExtensionName: varchar({ length: 20 }),
    beneficiaryBirthdate: date(),
    beneficiarySex: varchar({ length: 10 }),
    beneficiaryCivilStatus: varchar({ length: 20 }),
  },
  (t) => [
    check(
      'aics_members_chk',
      sql`${t.householdMemberCount} IS NULL OR ${t.householdMemberCount} >= 0`,
    ),
    check('aics_salary_chk', sql`${t.salary} IS NULL OR ${t.salary} >= 0`),
  ],
);

export const aicsFamilyMembers = pgTable(
  'aics_family_members',
  {
    id: uuid().primaryKey().defaultRandom(),
    recordId: uuid()
      .notNull()
      .references(() => beneficiaryRecords.id, { onDelete: 'cascade' }),
    lastName: varchar({ length: 100 }),
    firstName: varchar({ length: 100 }),
    middleName: varchar({ length: 100 }),
    extensionName: varchar({ length: 20 }),
    birthdate: date(),
    sex: varchar({ length: 10 }),
    civilStatus: varchar({ length: 20 }),
    relationship: varchar({ length: 64 }),
  },
  (t) => [index('aics_family_record_idx').on(t.recordId)],
);

/** TUPAD-only fields. Dependent columns are kept exactly as in the sheet. */
export const tupadDetails = pgTable(
  'tupad_details',
  {
    recordId: uuid()
      .primaryKey()
      .references(() => beneficiaryRecords.id, { onDelete: 'cascade' }),
    idType: varchar({ length: 64 }),
    idNumberEncrypted: text(), // AES-256-GCM, app layer
    idNumberHash: varchar({ length: 64 }), // keyed hash, for exact-match lookup
    epaymentAccountEncrypted: text(),
    beneficiaryType: varchar({ length: 100 }),
    occupation: varchar({ length: 150 }),
    averageMonthlyIncome: numeric({ precision: 12, scale: 2 }),
    dependentRaw: text(),
    relationshipToDependentRaw: text(),
    wantsWageOrSelfEmployment: varchar({ length: 1 }), // Y | N
    skillsTrainingNeeded: text(),
  },
  (t) => [
    check(
      'tupad_pref_chk',
      sql`${t.wantsWageOrSelfEmployment} IS NULL OR ${t.wantsWageOrSelfEmployment} IN ('Y','N')`,
    ),
    check(
      'tupad_income_chk',
      sql`${t.averageMonthlyIncome} IS NULL OR ${t.averageMonthlyIncome} >= 0`,
    ),
    index('tupad_id_hash_idx').on(t.idType, t.idNumberHash),
  ],
);

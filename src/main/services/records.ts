import { createHash } from 'node:crypto';
import {
  and,
  count,
  desc,
  eq,
  gte,
  ilike,
  isNotNull,
  isNull,
  lte,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import { getDatabase, pool } from '../database/client';
import {
  auditLogs,
  beneficiaryRecords,
  importBatches,
  users,
} from '../database/schema';
import {
  AppError,
  auditObject,
  type createHandlerFactory,
} from '../ipc/define-handler';
import { validateProgramRecordFields } from '@shared/contracts/record-validation';

type DefineHandler = ReturnType<typeof createHandlerFactory>;

function displayName(record: {
  firstName: string;
  middleName: string | null;
  lastName: string;
  extensionName: string | null;
}): string {
  return (
    [record.firstName, record.middleName, record.lastName, record.extensionName]
      .filter(Boolean)
      .join(' ') || 'Unidentified record'
  );
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, '\\$&');
}

function normalizeNameSearch(value: string): string {
  return value
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .trim();
}

function splitName(value: string) {
  const parts = value.trim().split(/\s+/).filter(Boolean);
  const firstName = (parts.shift() ?? '').slice(0, 100);
  const lastName = (parts.pop() ?? firstName).slice(0, 100);
  return {
    firstName,
    middleName: parts.join(' ').slice(0, 100) || null,
    lastName,
  };
}

function normalize(value: string): string {
  return value
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function makeRecordFields(input: {
  program?: string;
  fullName: string;
  address: string;
  recordDate: string;
  status: string;
  details: Record<string, string>;
}) {
  const { firstName, middleName, lastName } = splitName(input.fullName);
  const fullNameNorm = normalize(input.fullName).slice(0, 320);
  return {
    firstName,
    middleName,
    lastName,
    extensionName: null,
    firstNameNorm: normalize(firstName).slice(0, 100),
    lastNameNorm: normalize(lastName).slice(0, 100),
    fullNameNorm,
    recordDate: input.recordDate,
    status: input.status,
    streetPurok: input.address.slice(0, 200) || null,
    rowFingerprint: createHash('sha256')
      .update(
        [
          input.program ?? '',
          fullNameNorm,
          input.recordDate,
          normalize(input.address),
        ].join('\u001f'),
      )
      .digest('hex'),
    raw: {
      ...input.details,
      Address: input.address || null,
    },
  };
}

export function registerRecordHandlers(defineHandler: DefineHandler): void {
  defineHandler('system:status', {
    run: async () => {
      if (!pool || !process.env.BMS_DATABASE_URL?.trim()) {
        return {
          connected: false,
          schemaReady: false,
          message: 'BMS_DATABASE_URL is not configured.',
        };
      }

      try {
        const [status] = (
          await pool.query<{
            usersTable: boolean;
            recordsTable: boolean;
            importsTable: boolean;
            auditTable: boolean;
            attemptsTable: boolean;
          }>(`
          select
            to_regclass('public.users') is not null as "usersTable",
            to_regclass('public.beneficiary_records') is not null as "recordsTable",
            to_regclass('public.import_batches') is not null as "importsTable",
            to_regclass('public.audit_logs') is not null as "auditTable",
            to_regclass('public.login_attempts') is not null as "attemptsTable"
        `)
        ).rows;
        const schemaReady = Boolean(
          status?.usersTable &&
          status?.recordsTable &&
          status?.importsTable &&
          status?.auditTable &&
          status?.attemptsTable,
        );
        return {
          connected: true,
          schemaReady,
          message: schemaReady
            ? 'Connected to the local database.'
            : 'Database connected. Run the Drizzle migrations to create the app tables.',
        };
      } catch (error) {
        const code =
          error && typeof error === 'object' && 'code' in error
            ? error.code
            : null;
        console.error('[database:status]', code ?? 'UNKNOWN');
        const message =
          code === 'ECONNREFUSED'
            ? 'PostgreSQL is not running at the configured address.'
            : code === '28P01'
              ? 'PostgreSQL rejected the configured credentials.'
              : code === '3D000'
                ? 'The configured PostgreSQL database was not found.'
                : 'Could not connect to PostgreSQL. Check BMS_DATABASE_URL.';
        return { connected: false, schemaReady: false, message };
      }
    },
  });

  defineHandler('dashboard:summary', {
    run: async () => {
      const db = getDatabase();
      const [totals, programs, recentImports] = await Promise.all([
        db.select({ total: count() }).from(beneficiaryRecords),
        db
          .select({ program: beneficiaryRecords.program, total: count() })
          .from(beneficiaryRecords)
          .groupBy(beneficiaryRecords.program),
        db
          .select({
            id: importBatches.id,
            program: importBatches.program,
            fileName: importBatches.fileName,
            batchNumber: sql<string | null>`CASE
              WHEN ${importBatches.program} IN ('AICS', 'TUPAD')
              THEN ${importBatches.batchNumber}
              ELSE NULL
            END`,
            status: importBatches.status,
            createdAt: importBatches.createdAt,
          })
          .from(importBatches)
          .orderBy(desc(importBatches.createdAt))
          .limit(5),
      ]);
      const programCounts = new Map(
        programs.map((item) => [item.program, item.total]),
      );
      const [batchCount] = await db
        .select({ total: count() })
        .from(importBatches)
        .where(isNotNull(importBatches.batchNumber));
      return {
        totalRecords: totals[0]?.total ?? 0,
        aicsRecords: programCounts.get('AICS') ?? 0,
        tupadRecords: programCounts.get('TUPAD') ?? 0,
        recruitmentActivityRecords:
          programCounts.get('RECRUITMENT_ACTIVITY') ?? 0,
        livelihoodRecords: programCounts.get('LIVELIHOOD') ?? 0,
        educationalAssistanceRecords:
          programCounts.get('EDUCATIONAL_ASSISTANCE') ?? 0,
        importBatches: batchCount?.total ?? 0,
        recentImports,
      };
    },
  });

  defineHandler('records:search', {
    run: async (input) => {
      const db = getDatabase();
      const clauses: SQL[] = [];
      if (input.program !== 'ALL')
        clauses.push(eq(beneficiaryRecords.program, input.program));
      if (input.municipality) {
        clauses.push(
          ilike(beneficiaryRecords.cityMunicipality, input.municipality),
        );
      }
      if (input.barangay)
        clauses.push(ilike(beneficiaryRecords.barangay, input.barangay));
      if (input.fromDate)
        clauses.push(
          or(
            gte(beneficiaryRecords.recordDate, input.fromDate),
            and(
              isNull(beneficiaryRecords.recordDate),
              gte(
                beneficiaryRecords.createdAt,
                new Date(`${input.fromDate}T00:00:00`),
              ),
            ),
          )!,
        );
      if (input.toDate)
        clauses.push(
          or(
            lte(beneficiaryRecords.recordDate, input.toDate),
            and(
              isNull(beneficiaryRecords.recordDate),
              lte(
                beneficiaryRecords.createdAt,
                new Date(`${input.toDate}T23:59:59.999`),
              ),
            ),
          )!,
        );
      if (
        input.batchNumber &&
        input.program !== 'AICS' &&
        input.program !== 'TUPAD'
      )
        throw new AppError(
          'VALIDATION',
          'Batch filters are only available for AICS and TUPAD.',
        );
      if (input.batchNumber)
        clauses.push(eq(importBatches.batchNumber, input.batchNumber));
      if (input.query) {
        const terms = input.query.split(/\s+/).filter(Boolean);
        clauses.push(
          and(
            ...terms.map((term) => {
              const pattern = `%${escapeLike(term)}%`;
              const namePattern = `%${escapeLike(normalizeNameSearch(term))}%`;
              const matches = [
                ilike(beneficiaryRecords.fullNameNorm, namePattern),
                ilike(beneficiaryRecords.firstNameNorm, namePattern),
                ilike(beneficiaryRecords.lastNameNorm, namePattern),
                ilike(beneficiaryRecords.cityMunicipality, pattern),
                ilike(beneficiaryRecords.barangay, pattern),
                ilike(beneficiaryRecords.program, pattern),
                sql`${beneficiaryRecords.id}::text ILIKE ${pattern}`,
                sql`EXISTS (
                  SELECT 1
                  FROM jsonb_each_text(${beneficiaryRecords.raw} - 'sourceRowNumber') AS search_values(search_key, search_value)
                  WHERE search_values.search_value ILIKE ${pattern}
                )`,
              ];
              const digits = term.replace(/\D/g, '');
              if (digits) {
                matches.push(
                  ilike(beneficiaryRecords.contactNumberNorm, `%${digits}%`),
                );
              }
              return or(...matches)!;
            }),
          )!,
        );
      }
      const where = clauses.length ? and(...clauses) : undefined;
      const offset = (input.page - 1) * input.pageSize;
      const [items, totals] = await Promise.all([
        db
          .select({
            id: beneficiaryRecords.id,
            program: beneficiaryRecords.program,
            firstName: beneficiaryRecords.firstName,
            middleName: beneficiaryRecords.middleName,
            lastName: beneficiaryRecords.lastName,
            extensionName: beneficiaryRecords.extensionName,
            birthdate: beneficiaryRecords.birthdate,
            cityMunicipality: beneficiaryRecords.cityMunicipality,
            barangay: beneficiaryRecords.barangay,
            contactNumber: beneficiaryRecords.contactNumber,
            streetPurok: beneficiaryRecords.streetPurok,
            address: sql<string | null>`${beneficiaryRecords.raw}->>'Address'`,
            recordDate: beneficiaryRecords.recordDate,
            createdAt: beneficiaryRecords.createdAt,
            createdBy: sql<string | null>`(
              SELECT ${users.fullName}
              FROM ${users}
              WHERE ${users.id} = ${beneficiaryRecords.createdBy}
            )`,
            updatedAt: beneficiaryRecords.updatedAt,
            updatedBy: sql<string | null>`(
              SELECT ${users.fullName}
              FROM ${users}
              WHERE ${users.id} = ${beneficiaryRecords.updatedBy}
            )`,
            status: beneficiaryRecords.status,
            batchNumber: sql<string | null>`CASE
              WHEN ${beneficiaryRecords.program} IN ('AICS', 'TUPAD')
              THEN ${importBatches.batchNumber}
              ELSE NULL
            END`,
            programDetails: sql<
              Record<string, string | null>
            >`jsonb_build_object(
              'Type of requirement', ${beneficiaryRecords.raw}->>'Type of requirement',
              'Agency', ${beneficiaryRecords.raw}->>'Agency',
              'Job applied', ${beneficiaryRecords.raw}->>'Job applied',
              'Type of livelihood', ${beneficiaryRecords.raw}->>'Type of livelihood',
              'Grant amount', ${beneficiaryRecords.raw}->>'Grant amount',
              'Year level', ${beneficiaryRecords.raw}->>'Year level',
              'Course', ${beneficiaryRecords.raw}->>'Course',
              'Other details', ${beneficiaryRecords.raw}->>'Other details'
            )`,
          })
          .from(beneficiaryRecords)
          .innerJoin(
            importBatches,
            eq(beneficiaryRecords.importBatchId, importBatches.id),
          )
          .where(where)
          .orderBy(
            desc(beneficiaryRecords.recordDate),
            desc(beneficiaryRecords.createdAt),
          )
          .limit(input.pageSize)
          .offset(offset),
        db
          .select({ total: count() })
          .from(beneficiaryRecords)
          .innerJoin(
            importBatches,
            eq(beneficiaryRecords.importBatchId, importBatches.id),
          )
          .where(where),
      ]);
      return {
        items: items.map((record) => ({
          ...record,
          name: displayName(record),
        })),
        total: totals[0]?.total ?? 0,
        page: input.page,
        pageSize: input.pageSize,
      };
    },
  });

  defineHandler('records:get', {
    run: async (input) => {
      const [record] = await getDatabase()
        .select({
          id: beneficiaryRecords.id,
          program: beneficiaryRecords.program,
          firstName: beneficiaryRecords.firstName,
          middleName: beneficiaryRecords.middleName,
          lastName: beneficiaryRecords.lastName,
          extensionName: beneficiaryRecords.extensionName,
          birthdate: beneficiaryRecords.birthdate,
          sex: beneficiaryRecords.sex,
          civilStatus: beneficiaryRecords.civilStatus,
          region: beneficiaryRecords.region,
          province: beneficiaryRecords.province,
          cityMunicipality: beneficiaryRecords.cityMunicipality,
          barangay: beneficiaryRecords.barangay,
          district: beneficiaryRecords.district,
          streetPurok: beneficiaryRecords.streetPurok,
          address: sql<string | null>`${beneficiaryRecords.raw}->>'Address'`,
          contactNumber: beneficiaryRecords.contactNumber,
          recordDate: beneficiaryRecords.recordDate,
          createdAt: beneficiaryRecords.createdAt,
          createdBy: sql<string | null>`(
            SELECT ${users.fullName}
            FROM ${users}
            WHERE ${users.id} = ${beneficiaryRecords.createdBy}
          )`,
          updatedAt: beneficiaryRecords.updatedAt,
          updatedBy: sql<string | null>`(
            SELECT ${users.fullName}
            FROM ${users}
            WHERE ${users.id} = ${beneficiaryRecords.updatedBy}
          )`,
          raw: beneficiaryRecords.raw,
          status: beneficiaryRecords.status,
          batchNumber: sql<string | null>`CASE
            WHEN ${beneficiaryRecords.program} IN ('AICS', 'TUPAD')
            THEN ${importBatches.batchNumber}
            ELSE NULL
          END`,
          programDetails: sql<Record<string, string | null>>`jsonb_build_object(
            'Type of requirement', ${beneficiaryRecords.raw}->>'Type of requirement',
            'Agency', ${beneficiaryRecords.raw}->>'Agency',
            'Job applied', ${beneficiaryRecords.raw}->>'Job applied',
            'Type of livelihood', ${beneficiaryRecords.raw}->>'Type of livelihood',
            'Grant amount', ${beneficiaryRecords.raw}->>'Grant amount',
            'Year level', ${beneficiaryRecords.raw}->>'Year level',
            'Course', ${beneficiaryRecords.raw}->>'Course',
            'Other details', ${beneficiaryRecords.raw}->>'Other details'
          )`,
        })
        .from(beneficiaryRecords)
        .innerJoin(
          importBatches,
          eq(beneficiaryRecords.importBatchId, importBatches.id),
        )
        .where(eq(beneficiaryRecords.id, input.id))
        .limit(1);
      if (!record) return null;
      return { ...record, name: displayName(record) };
    },
  });

  defineHandler('records:batches', {
    run: async ({ program }) => {
      if (program !== 'AICS' && program !== 'TUPAD') return [];
      return getDatabase()
        .selectDistinct({ batchNumber: importBatches.batchNumber })
        .from(importBatches)
        .where(
          and(
            eq(importBatches.program, program),
            sql`${importBatches.batchNumber} IS NOT NULL`,
          ),
        )
        .orderBy(desc(importBatches.batchNumber));
    },
  });

  defineHandler('records:create', {
    adminOnly: true,
    audited: true,
    audit: {
      entityType: 'beneficiary_record',
      entityId: (_input, data) => {
        const id = auditObject(data).id;
        return typeof id === 'string' ? id : null;
      },
      details: (_input, data) => {
        const result = auditObject(data);
        return { program: result.program, recordName: result.name };
      },
    },
    run: async (input, { user }) => {
      if (!user) throw new AppError('UNAUTHENTICATED', 'Please sign in.');
      if (input.program === 'AICS' || input.program === 'TUPAD')
        throw new AppError(
          'VALIDATION',
          'AICS and TUPAD records must be added by importing their official workbook.',
        );
      const db = getDatabase();
      const created = await db.transaction(async (tx) => {
        const [batch] = await tx
          .insert(importBatches)
          .values({
            program: input.program,
            sourceType: 'paste',
            fileName: 'Manually entered record',
            mapping: { source: 'manual-entry' },
            status: 'committed',
            totals: { total: 1, imported: 1 },
            importedBy: user.userId,
            committedAt: new Date(),
          })
          .returning({ id: importBatches.id });
        if (!batch)
          throw new AppError('INTERNAL', 'Record batch could not be created.');
        const [record] = await tx
          .insert(beneficiaryRecords)
          .values({
            ...makeRecordFields({ ...input, program: input.program }),
            program: input.program,
            createdBy: user.userId,
            importBatchId: batch.id,
            sourceRowNumber: 1,
            rowFingerprint: createHash('sha256')
              .update(`${batch.id}:${input.fullName}`)
              .digest('hex'),
          })
          .returning({ id: beneficiaryRecords.id });
        if (!record)
          throw new AppError('INTERNAL', 'Record could not be created.');
        return { ...record, program: input.program, name: input.fullName };
      });
      return created;
    },
  });

  defineHandler('records:update', {
    adminOnly: true,
    audited: true,
    audit: {
      entityType: 'beneficiary_record',
      entityId: (_input, data) => {
        const id = auditObject(data).id;
        return typeof id === 'string' ? id : null;
      },
      details: (_input, data) => {
        const result = auditObject(data);
        return { program: result.program, recordName: result.name };
      },
    },
    run: async (input, { user }) => {
      if (!user) throw new AppError('UNAUTHENTICATED', 'Please sign in.');
      const db = getDatabase();
      const [existing] = await db
        .select({
          raw: beneficiaryRecords.raw,
          program: beneficiaryRecords.program,
        })
        .from(beneficiaryRecords)
        .where(eq(beneficiaryRecords.id, input.id))
        .limit(1);
      if (!existing)
        throw new AppError(
          'NOT_FOUND',
          'The selected record no longer exists.',
        );
      if (!isRecord(existing.raw))
        throw new AppError(
          'INTERNAL',
          'The selected record details are invalid.',
        );
      const validationIssues = validateProgramRecordFields(
        existing.program,
        input.address,
        input.details,
      );
      if (validationIssues.length) {
        throw new AppError(
          'VALIDATION',
          validationIssues.map((issue) => issue.message).join(' '),
        );
      }
      const [updated] = await db
        .update(beneficiaryRecords)
        .set({
          ...makeRecordFields({
            ...input,
            program: existing.program,
            details: input.details,
          }),
          updatedAt: new Date(),
          updatedBy: user.userId,
          raw: {
            ...existing.raw,
            ...input.details,
            Address: input.address || null,
          },
        })
        .where(eq(beneficiaryRecords.id, input.id))
        .returning({ id: beneficiaryRecords.id });
      if (!updated)
        throw new AppError(
          'NOT_FOUND',
          'The selected record no longer exists.',
        );
      return {
        ...updated,
        program: existing.program,
        name: input.fullName,
      };
    },
  });

  defineHandler('records:delete', {
    adminOnly: true,
    audited: 'failure',
    run: async ({ id }, { user }) => {
      if (!user) throw new AppError('UNAUTHENTICATED', 'Please sign in.');
      return getDatabase().transaction(async (tx) => {
        const [existing] = await tx
          .select({
            program: beneficiaryRecords.program,
            firstName: beneficiaryRecords.firstName,
            middleName: beneficiaryRecords.middleName,
            lastName: beneficiaryRecords.lastName,
            extensionName: beneficiaryRecords.extensionName,
          })
          .from(beneficiaryRecords)
          .where(eq(beneficiaryRecords.id, id))
          .limit(1);
        if (!existing)
          throw new AppError(
            'NOT_FOUND',
            'The selected record no longer exists.',
          );
        const [deleted] = await tx
          .delete(beneficiaryRecords)
          .where(eq(beneficiaryRecords.id, id))
          .returning({ id: beneficiaryRecords.id });
        if (!deleted)
          throw new AppError(
            'NOT_FOUND',
            'The selected record no longer exists.',
          );
        const recordName = displayName(existing);
        await tx.insert(auditLogs).values({
          userId: user.userId,
          action: 'records:delete',
          entityType: 'beneficiary_record',
          entityId: deleted.id,
          result: 'success',
          details: {
            channel: 'records:delete',
            actorName: user.fullName,
            actorUsername: user.username,
            program: existing.program,
            recordName,
          },
        });
        return {
          ...deleted,
          program: existing.program,
          name: recordName,
        };
      });
    },
  });

  defineHandler('import:history', {
    adminOnly: true,
    run: async () =>
      getDatabase()
        .select({
          id: importBatches.id,
          program: importBatches.program,
          sourceType: importBatches.sourceType,
          fileName: importBatches.fileName,
          batchNumber: sql<string | null>`CASE
            WHEN ${importBatches.program} IN ('AICS', 'TUPAD')
            THEN ${importBatches.batchNumber}
            ELSE NULL
          END`,
          status: importBatches.status,
          totals: importBatches.totals,
          createdAt: importBatches.createdAt,
          committedAt: importBatches.committedAt,
          importedBy: users.fullName,
        })
        .from(importBatches)
        .leftJoin(users, eq(importBatches.importedBy, users.id))
        .orderBy(desc(importBatches.createdAt))
        .limit(100),
  });
}

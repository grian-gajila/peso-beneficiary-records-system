import { and, count, desc, eq, ilike, or, sql, type SQL } from 'drizzle-orm';
import { getDatabase, pool } from '../database/client';
import { beneficiaryRecords, importBatches, users } from '../database/schema';
import { type createHandlerFactory } from '../ipc/define-handler';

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
        .from(importBatches);
      return {
        totalRecords: totals[0]?.total ?? 0,
        aicsRecords: programCounts.get('AICS') ?? 0,
        tupadRecords: programCounts.get('TUPAD') ?? 0,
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
            recordDate: beneficiaryRecords.recordDate,
            createdAt: beneficiaryRecords.createdAt,
          })
          .from(beneficiaryRecords)
          .where(where)
          .orderBy(
            desc(beneficiaryRecords.recordDate),
            desc(beneficiaryRecords.createdAt),
          )
          .limit(input.pageSize)
          .offset(offset),
        db.select({ total: count() }).from(beneficiaryRecords).where(where),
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
          contactNumber: beneficiaryRecords.contactNumber,
          recordDate: beneficiaryRecords.recordDate,
          raw: beneficiaryRecords.raw,
        })
        .from(beneficiaryRecords)
        .where(eq(beneficiaryRecords.id, input.id))
        .limit(1);
      if (!record) return null;
      return { ...record, name: displayName(record) };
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

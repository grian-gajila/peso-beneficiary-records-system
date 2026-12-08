import { writeFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { BrowserWindow, dialog } from 'electron';
import type { IpcInput, ProgramFilter } from '@shared/contracts/ipc';
import { getDatabase } from '../database/client';
import { auditLogs } from '../database/schema';
import type { SessionUser } from '../infrastructure/session-store';
import { AppError, type createHandlerFactory } from '../ipc/define-handler';

type DefineHandler = ReturnType<typeof createHandlerFactory>;
type ExportInput = IpcInput<'records:export'>;
type ExportRow = ExportInput['rows'][number];

function usesBatchNumbers(program: string): boolean {
  return program === 'AICS' || program === 'TUPAD';
}

function exportFields(program: string): string[] {
  if (program === 'RECRUITMENT_ACTIVITY') {
    return ['Type of requirement', 'Agency', 'Job applied', 'Other details'];
  }
  if (program === 'LIVELIHOOD') {
    return ['Type of livelihood', 'Grant amount', 'Other details'];
  }
  if (program === 'EDUCATIONAL_ASSISTANCE') {
    return ['Year level', 'Course', 'Other details'];
  }
  if (program === 'ALL') {
    return [
      'Type of requirement',
      'Agency',
      'Job applied',
      'Type of livelihood',
      'Grant amount',
      'Year level',
      'Course',
      'Other details',
    ];
  }
  return [];
}

function csvCell(value: string): string {
  let firstMeaningfulIndex = 0;
  while (
    firstMeaningfulIndex < value.length &&
    value.charCodeAt(firstMeaningfulIndex) <= 0x20
  ) {
    firstMeaningfulIndex += 1;
  }
  const firstMeaningfulCharacter = value[firstMeaningfulIndex];
  const safeValue =
    firstMeaningfulCharacter !== undefined &&
    '=+-@'.includes(firstMeaningfulCharacter)
      ? `'${value}`
      : value;
  return `"${safeValue.replaceAll('"', '""')}"`;
}

function csvContent(program: ProgramFilter, rows: ExportRow[]): string {
  const showBatch = program === 'ALL' || usesBatchNumbers(program);
  const showStatus = program === 'ALL' || !usesBatchNumbers(program);
  const showLocality = program === 'ALL' || usesBatchNumbers(program);
  const detailFields = exportFields(program);
  const data = [
    [
      'Name',
      'Program',
      'Address',
      'Birth date',
      ...(showLocality ? ['Municipality', 'Barangay'] : []),
      'Record date',
      ...(showStatus ? ['Status'] : []),
      ...(showBatch ? ['Batch'] : []),
      ...detailFields,
    ],
    ...rows.map((record) => [
      record.name,
      record.program,
      record.address ?? record.streetPurok ?? '',
      record.birthdate ?? '',
      ...(showLocality
        ? [record.cityMunicipality ?? '', record.barangay ?? '']
        : []),
      record.recordDate ?? '',
      ...(showStatus
        ? [
            usesBatchNumbers(record.program)
              ? ''
              : record.status.replaceAll('_', ' '),
          ]
        : []),
      ...(showBatch ? [record.batchNumber ?? ''] : []),
      ...detailFields.map((field) => record.programDetails[field] ?? ''),
    ]),
  ];
  return data.map((row) => row.map(csvCell).join(',')).join('\r\n');
}

async function writeReportAudit(
  user: SessionUser | null,
  action: string,
  result: string,
  details: Record<string, unknown>,
): Promise<void> {
  if (!user) throw new AppError('UNAUTHENTICATED', 'Please sign in.');
  await getDatabase()
    .insert(auditLogs)
    .values({
      userId: user.userId,
      action,
      entityType: 'record_report',
      result,
      details: {
        actorName: user.fullName,
        actorUsername: user.username,
        ...details,
      },
    });
}

export function registerReportHandlers(defineHandler: DefineHandler): void {
  defineHandler('records:export', {
    run: async ({ program, page, rows }, { user, event }) => {
      if (!user) throw new AppError('UNAUTHENTICATED', 'Please sign in.');
      const owner = BrowserWindow.fromWebContents(event.sender);
      if (!owner) {
        await writeReportAudit(user, 'records:export', 'failure', {
          program,
          recordCount: rows.length,
          error: 'Could not open a save dialog for this report.',
        });
        throw new AppError(
          'INTERNAL',
          'Could not open a save dialog for this report.',
        );
      }
      await writeReportAudit(user, 'records:export', 'started', {
        program,
        recordCount: rows.length,
      });

      let saveResult: Awaited<ReturnType<typeof dialog.showSaveDialog>>;
      try {
        saveResult = await dialog.showSaveDialog(owner, {
          title: 'Export beneficiary records',
          defaultPath: `${program.toLowerCase()}-records-page-${page}.csv`,
          filters: [{ name: 'CSV spreadsheet', extensions: ['csv'] }],
        });
      } catch (error) {
        console.error('[records:export] Save dialog failed', error);
        await writeReportAudit(user, 'records:export', 'failure', {
          program,
          recordCount: rows.length,
          error: 'Save dialog failed to open.',
        });
        throw error;
      }
      const { canceled, filePath } = saveResult;
      if (canceled || !filePath) {
        await writeReportAudit(user, 'records:export', 'cancelled', {
          program,
          recordCount: rows.length,
        });
        return { cancelled: true as const };
      }

      try {
        await writeFile(filePath, csvContent(program, rows), {
          encoding: 'utf8',
        });
      } catch (error) {
        console.error('[records:export] CSV file write failed', error);
        await writeReportAudit(user, 'records:export', 'failure', {
          program,
          recordCount: rows.length,
          errorCode:
            typeof error === 'object' &&
            error !== null &&
            'code' in error &&
            typeof error.code === 'string'
              ? error.code
              : 'UNKNOWN',
        });
        throw error;
      }

      try {
        await writeReportAudit(user, 'records:export', 'success', {
          program,
          recordCount: rows.length,
          fileName: basename(filePath),
        });
      } catch (error) {
        console.error('[records:export] Completion audit failed', error);
        throw new AppError(
          'INTERNAL',
          'The CSV file was written, but the audit completion entry could not be saved.',
        );
      }
      return { cancelled: false as const, fileName: basename(filePath) };
    },
  });

  defineHandler('records:print', {
    run: async ({ program, recordCount }, { user, event }) => {
      if (!user) throw new AppError('UNAUTHENTICATED', 'Please sign in.');
      await writeReportAudit(user, 'records:print', 'started', {
        program,
        recordCount,
      });

      try {
        const result = await new Promise<{
          success: boolean;
          failureReason: string | null;
        }>((resolve, reject) => {
          try {
            event.sender.print(
              { printBackground: true },
              (success, failureReason) => {
                resolve({
                  success,
                  failureReason: success ? null : failureReason,
                });
              },
            );
          } catch (error) {
            reject(error);
          }
        });
        const outcome = result.success
          ? 'success'
          : result.failureReason === 'cancelled'
            ? 'cancelled'
            : 'failure';
        await writeReportAudit(user, 'records:print', outcome, {
          program,
          recordCount,
          failureReason: result.failureReason,
          outcomeNote: result.success
            ? 'Print job sent to the system; physical output cannot be verified.'
            : null,
        });
        return result;
      } catch (error) {
        await writeReportAudit(user, 'records:print', 'failure', {
          program,
          recordCount,
          error: 'Print request failed before a result was received.',
        });
        throw error;
      }
    },
  });
}

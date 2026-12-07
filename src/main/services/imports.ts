import {
  randomBytes,
  randomUUID,
  createHash,
  createHmac,
  createCipheriv,
} from 'node:crypto';
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { app, dialog, safeStorage } from 'electron';
import ExcelJS from 'exceljs';
import { and, eq, isNotNull, or, sql } from 'drizzle-orm';
import { getDatabase } from '../database/client';
import {
  aicsDetails,
  aicsFamilyMembers,
  beneficiaryRecords,
  importBatches,
  tupadDetails,
} from '../database/schema';
import {
  AppError,
  auditObject,
  type createHandlerFactory,
} from '../ipc/define-handler';
import type { SessionUser } from '../infrastructure/session-store';
import type { Program } from '@shared/contracts/ipc';

const MAX_FILE_BYTES = 20 * 1024 * 1024;
const MAX_ROWS = 30_000;
const MAX_COLUMNS = 512;
const MAX_WORKSHEETS = 50;
const MAX_POPULATED_CELLS = 2_000_000;
const STAGE_TTL_MS = 30 * 60 * 1000;
const AICS_RELATIONSHIP_COLUMN = 21;

type CellValue = unknown;
type FamilyMember = {
  lastName: string;
  firstName: string;
  middleName: string | null;
  birthdate: string | null;
};

type ParsedRow = {
  sourceRowNumber: number;
  name: string;
  record: {
    program: Program;
    recordDate: string | null;
    lastName: string;
    firstName: string;
    middleName: string | null;
    extensionName: string | null;
    lastNameNorm: string;
    firstNameNorm: string;
    fullNameNorm: string;
    birthdate: string | null;
    sex: string | null;
    civilStatus: string | null;
    region: string | null;
    province: string | null;
    cityMunicipality: string | null;
    barangay: string | null;
    district: string | null;
    streetPurok: string | null;
    contactNumber: string | null;
    contactNumberNorm: string | null;
    rowFingerprint: string;
    raw: Record<string, unknown>;
  };
  aics: {
    householdMemberCount: number | null;
    occupation: string | null;
    salary: string | null;
    relationshipToBeneficiary: string | null;
    beneficiaryLastName: string | null;
    beneficiaryFirstName: string | null;
    beneficiaryMiddleName: string | null;
    beneficiaryExtensionName: string | null;
    beneficiaryBirthdate: string | null;
    beneficiarySex: string | null;
    beneficiaryCivilStatus: string | null;
  } | null;
  tupad: {
    idType: string | null;
    idNumber: string | null;
    epaymentAccount: string | null;
    beneficiaryType: string | null;
    occupation: string | null;
    averageMonthlyIncome: string | null;
    dependentRaw: string | null;
    relationshipToDependentRaw: string | null;
    wantsWageOrSelfEmployment: 'Y' | 'N' | null;
    skillsTrainingNeeded: string | null;
  } | null;
  familyMembers: FamilyMember[];
  fingerprint: string;
};

type PreviewRow = {
  sourceRowNumber: number;
  name: string;
  birthdate: string | null;
  barangay: string | null;
};

type ParsedSheet = {
  name: string;
  headers: string[];
  rows: ParsedRow[];
};

type StagedImport = {
  id: string;
  program: Program;
  userId: string;
  fileName: string;
  fileSha256: string;
  createdAt: number;
  sheets: Map<string, ParsedSheet>;
  selectedSheet: string | null;
};

type DefineHandler = ReturnType<typeof createHandlerFactory>;

const stagedImports = new Map<string, StagedImport>();
let cachedEncryptionKey: Buffer | null = null;

function requireAdministrator(user: SessionUser | null): SessionUser {
  if (!user || user.role !== 'admin') {
    throw new AppError('FORBIDDEN', 'Only an administrator can import data.');
  }
  return user;
}

function text(value: CellValue): string {
  if (value === null || value === undefined) return '';
  if (value instanceof Date) return value.toISOString();
  return String(value).trim();
}

function normalize(value: string): string {
  return value
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeHeader(value: string): string {
  return normalize(value).replace(/[^\p{L}\p{N}]/gu, '');
}

function cellValue(cell: ExcelJS.Cell): CellValue {
  const value = cell.value;
  if (value instanceof Date) return value;
  if (typeof value === 'number') return cell.text || value;
  if (typeof value === 'object' && value !== null) {
    if ('result' in value && value.result !== undefined) return value.result;
    if ('text' in value && typeof value.text === 'string') return value.text;
    if ('richText' in value && Array.isArray(value.richText)) {
      return value.richText.map((item) => item.text).join('');
    }
    return '';
  }
  return value ?? '';
}

function dateIso(year: number, month: number, day: number): string | null {
  if (
    !Number.isInteger(year) ||
    !Number.isInteger(month) ||
    !Number.isInteger(day)
  )
    return null;
  const candidate = new Date(Date.UTC(year, month - 1, day));
  if (
    candidate.getUTCFullYear() !== year ||
    candidate.getUTCMonth() !== month - 1 ||
    candidate.getUTCDate() !== day
  ) {
    return null;
  }
  return `${year.toString().padStart(4, '0')}-${month.toString().padStart(2, '0')}-${day
    .toString()
    .padStart(2, '0')}`;
}

const months: Record<string, number> = {
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  may: 5,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  sept: 9,
  oct: 10,
  nov: 11,
  dec: 12,
};

function parseDate(value: CellValue): string | null {
  if (value instanceof Date) {
    return dateIso(
      value.getUTCFullYear(),
      value.getUTCMonth() + 1,
      value.getUTCDate(),
    );
  }
  const source = text(value);
  if (!source) return null;

  const compact = source.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (compact)
    return dateIso(Number(compact[1]), Number(compact[2]), Number(compact[3]));

  const yearFirst = source.match(/^(\d{4})[./-](\d{1,2})[./-](\d{1,2})$/);
  if (yearFirst)
    return dateIso(
      Number(yearFirst[1]),
      Number(yearFirst[2]),
      Number(yearFirst[3]),
    );

  const monthFirst = source.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{4})$/);
  if (monthFirst)
    return dateIso(
      Number(monthFirst[3]),
      Number(monthFirst[1]),
      Number(monthFirst[2]),
    );

  const named = source.match(/^([A-Za-z]+)\.?\s+(\d{1,2}),?\s+(\d{4})$/);
  if (named) {
    const month =
      months[named[1]!.toLowerCase().slice(0, 4)] ??
      months[named[1]!.toLowerCase().slice(0, 3)];
    if (month) return dateIso(Number(named[3]), month, Number(named[2]));
  }

  const serial = source.match(/^\d+(?:\.\d+)?$/);
  if (serial) {
    const valueNumber = Number(source);
    if (valueNumber > 20_000 && valueNumber < 80_000) {
      const date = new Date(
        Date.UTC(1899, 11, 30) + Math.floor(valueNumber) * 86_400_000,
      );
      return dateIso(
        date.getUTCFullYear(),
        date.getUTCMonth() + 1,
        date.getUTCDate(),
      );
    }
  }
  return null;
}

function parseDateParts(
  monthValue: CellValue,
  dayValue: CellValue,
  yearValue: CellValue,
): string | null {
  const monthText = text(monthValue).toLowerCase().replace('.', '');
  const month = Number.isFinite(Number(monthText))
    ? Number(monthText)
    : (months[monthText.slice(0, 4)] ?? months[monthText.slice(0, 3)]);
  if (!month) return null;
  return dateIso(Number(text(yearValue)), month, Number(text(dayValue)));
}

function nullableText(value: CellValue, maxLength?: number): string | null {
  const source = text(value);
  return source
    ? maxLength === undefined
      ? source
      : source.slice(0, maxLength)
    : null;
}

function parseNumber(value: CellValue): number | null {
  const source = text(value).replace(/[₱$,\s]/g, '');
  if (!source) return null;
  const parsed = Number(source);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

function parseMoney(value: CellValue): string | null {
  const parsed = parseNumber(value);
  return parsed === null || parsed > 9_999_999_999.99
    ? null
    : parsed.toFixed(2);
}

function normalizeSex(value: CellValue): string | null {
  const source = text(value).toLowerCase();
  if (!source) return null;
  if (source === 'm' || source === 'male') return 'male';
  if (source === 'f' || source === 'female') return 'female';
  return null;
}

function parsePreference(value: CellValue): 'Y' | 'N' | null {
  const source = text(value).trim().toUpperCase();
  if (!source) return null;
  if (source === 'Y' || source === 'YES') return 'Y';
  if (source === 'N' || source === 'NO') return 'N';
  return null;
}

function parseFamilyMember(value: CellValue): FamilyMember | null {
  const source = text(value);
  if (!source) return null;
  const datePattern =
    /\b(?:JAN(?:UARY)?|FEB(?:RUARY)?|MAR(?:CH)?|APR(?:IL)?|MAY|JUN(?:E)?|JUL(?:Y)?|AUG(?:UST)?|SEP(?:T(?:EMBER)?)?|OCT(?:OBER)?|NOV(?:EMBER)?|DEC(?:EMBER)?)\.?\s+\d{1,2},?\s+\d{4}\b|\b\d{4}[./-]\d{1,2}[./-]\d{1,2}\b|\b\d{1,2}[./-]\d{1,2}[./-]\d{4}\b/i;
  const dateMatch = source.match(datePattern);
  const date = dateMatch ? parseDate(dateMatch[0]) : null;
  if (dateMatch && !date) return null;
  const nameText = dateMatch
    ? source
        .replace(dateMatch[0], '')
        .replace(/[/|;]+/g, ' ')
        .trim()
    : source;
  const comma = nameText.indexOf(',');
  if (comma < 1) return null;
  const lastName = nameText.slice(0, comma).trim();
  const givenNames = nameText
    .slice(comma + 1)
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  const firstName = givenNames.shift() ?? '';
  if (!lastName || !firstName) return null;
  return {
    lastName: lastName.slice(0, 100),
    firstName: firstName.slice(0, 100),
    middleName: givenNames.join(' ').slice(0, 100) || null,
    birthdate: date,
  };
}

function recordFingerprint(
  program: Program,
  fields: {
    fullNameNorm: string;
    birthdate: string | null;
    recordDate: string | null;
    barangay: string | null;
    cityMunicipality: string | null;
    contactNumberNorm: string | null;
  },
): string {
  return createHash('sha256')
    .update(
      [
        program,
        fields.fullNameNorm,
        fields.birthdate ?? '',
        fields.recordDate ?? '',
        normalize(fields.barangay ?? ''),
        normalize(fields.cityMunicipality ?? ''),
        fields.contactNumberNorm ?? '',
      ].join('\u001f'),
    )
    .digest('hex');
}

function headerLabels(
  worksheet: ExcelJS.Worksheet,
  dataStartRow: number,
): string[] {
  const labels: string[] = [];
  for (let column = 1; column <= worksheet.actualColumnCount; column += 1) {
    const fragments: string[] = [];
    for (let rowNumber = 1; rowNumber < dataStartRow; rowNumber += 1) {
      const label = worksheet.getRow(rowNumber).getCell(column).text.trim();
      if (label && !fragments.includes(label)) fragments.push(label);
    }
    labels.push(fragments.join(' ').trim());
  }
  return labels;
}

function findDataStartRow(worksheet: ExcelJS.Worksheet): number | null {
  const searchTo = Math.min(worksheet.rowCount, 50);
  for (let rowNumber = 1; rowNumber <= searchTo; rowNumber += 1) {
    const firstCell = worksheet.getRow(rowNumber).getCell(1);
    const value = text(cellValue(firstCell));
    if (/^\d+$/.test(value) && Number(value) > 0) return rowNumber;
    const headerValues = Array.from(
      { length: worksheet.actualColumnCount },
      (_, index) =>
        normalizeHeader(worksheet.getRow(rowNumber).getCell(index + 1).text),
    );
    if (
      headerValues.some((header) =>
        ['fullname', 'beneficiaryname', 'name'].includes(header),
      )
    ) {
      return rowNumber + 1;
    }
  }
  return null;
}

function matchesTemplate(program: Program, labels: string[]): boolean {
  const includes = (columnIndex: number, expected: string): boolean =>
    normalizeHeader(labels[columnIndex] ?? '').includes(
      normalizeHeader(expected),
    );

  if (program === 'TUPAD') {
    return (
      includes(1, 'first name') &&
      includes(2, 'middle name') &&
      includes(3, 'last name') &&
      includes(5, 'birthdate') &&
      includes(6, 'barangay') &&
      includes(10, 'type of id') &&
      includes(11, 'id number') &&
      includes(13, 'e-payment') &&
      includes(23, 'relationship to dependent')
    );
  }

  if (program !== 'AICS') {
    const normalized = labels.map(normalizeHeader);
    return (
      normalized.some((header) =>
        ['fullname', 'beneficiaryname', 'name'].includes(header),
      ) &&
      normalized.some((header) =>
        [
          'address',
          'completeaddress',
          'residentialaddress',
          'fulladdress',
        ].includes(header),
      )
    );
  }

  const relationshipColumn = labels.findIndex((label) =>
    normalizeHeader(label).includes('relationshiptobeneficiary'),
  );
  const familyMemberColumns = labels.filter((label) =>
    normalizeHeader(label).includes('familymember'),
  );

  return (
    includes(2, 'last name') &&
    includes(3, 'first name') &&
    includes(10, 'street') &&
    relationshipColumn >= AICS_RELATIONSHIP_COLUMN &&
    normalizeHeader(labels[relationshipColumn + 1] ?? '').includes(
      'lastname',
    ) &&
    normalizeHeader(labels[relationshipColumn + 2] ?? '').includes(
      'firstname',
    ) &&
    familyMemberColumns.length > 0
  );
}

function rawRow(
  program: Program,
  labels: string[],
  values: CellValue[],
  sourceRowNumber: number,
): Record<string, unknown> {
  const sensitiveColumns =
    program === 'TUPAD' ? new Set([11, 13]) : new Set<number>();
  const result: Record<string, unknown> = { sourceRowNumber };
  labels.forEach((label, index) => {
    const key = label ? `${label} [${index + 1}]` : `Column ${index + 1}`;
    const value = values[index];
    result[key] = sensitiveColumns.has(index)
      ? text(value)
        ? '[REDACTED]'
        : null
      : value instanceof Date
        ? value.toISOString().slice(0, 10)
        : value;
  });
  return result;
}

function createParsedRow(
  program: Program,
  labels: string[],
  values: CellValue[],
  sourceRowNumber: number,
): ParsedRow {
  if (program !== 'AICS' && program !== 'TUPAD') {
    const normalizedLabels = labels.map(normalizeHeader);
    const findColumn = (...names: string[]) =>
      normalizedLabels.findIndex((header) => names.includes(header));
    const valueAt = (index: number) => (index < 0 ? '' : text(values[index]));
    const fullNameIndex = findColumn('fullname', 'beneficiaryname', 'name');
    let fullName = valueAt(fullNameIndex);
    if (fullName.includes(',')) {
      const [last, ...given] = fullName.split(',');
      fullName = [...given.join(' ').trim().split(/\s+/), last?.trim()]
        .filter(Boolean)
        .join(' ');
    }
    const nameParts = fullName.split(/\s+/).filter(Boolean);
    const firstName = (nameParts.shift() ?? '').slice(0, 100);
    const lastName = (nameParts.pop() ?? firstName).slice(0, 100);
    const middleName = nameParts.join(' ').slice(0, 100) || null;
    const addressIndex = findColumn(
      'address',
      'completeaddress',
      'residentialaddress',
      'fulladdress',
    );
    const address = valueAt(addressIndex);
    const dateIndex = findColumn('date', 'recorddate', 'applicationdate');
    const recordDate = parseDate(values[dateIndex] ?? '');
    const firstNameNorm = normalize(firstName);
    const lastNameNorm = normalize(lastName);
    const fullNameNorm = normalize(fullName).slice(0, 320);
    const cityMunicipality = nullableText(
      values[findColumn('citymunicipality', 'municipality', 'city')],
      100,
    );
    const barangay = nullableText(values[findColumn('barangay')], 100);
    const raw: Record<string, unknown> = {
      ...rawRow(program, labels, values, sourceRowNumber),
      Address: address || null,
      'Other details':
        valueAt(findColumn('otherdetails', 'remarks', 'notes')) || null,
    };
    if (program === 'RECRUITMENT_ACTIVITY') {
      raw['Type of requirement'] =
        valueAt(findColumn('typeofrequirement', 'requirementtype')) || null;
      raw.Agency = valueAt(findColumn('agency')) || null;
      raw['Job applied'] =
        valueAt(findColumn('jobapplied', 'positionappliedfor')) || null;
    } else if (program === 'LIVELIHOOD') {
      raw['Type of livelihood'] =
        valueAt(findColumn('typeoflivelihood', 'livelihoodtype')) || null;
      raw['Grant amount'] =
        valueAt(findColumn('grantamount', 'amountofgrant')) || null;
    } else if (program === 'EDUCATIONAL_ASSISTANCE') {
      raw['Year level'] = valueAt(findColumn('yearlevel', 'year')) || null;
      raw.Course = valueAt(findColumn('course', 'programcourse')) || null;
    }
    const record = {
      program,
      recordDate,
      lastName,
      firstName,
      middleName,
      extensionName: null,
      lastNameNorm,
      firstNameNorm,
      fullNameNorm,
      birthdate: null,
      sex: null,
      civilStatus: null,
      region: null,
      province: nullableText(values[findColumn('province')], 100),
      cityMunicipality,
      barangay,
      district: null,
      streetPurok: address.slice(0, 200) || null,
      contactNumber: null,
      contactNumberNorm: null,
      rowFingerprint: recordFingerprint(program, {
        fullNameNorm,
        birthdate: null,
        recordDate,
        barangay,
        cityMunicipality,
        contactNumberNorm: null,
      }),
      raw,
    };
    return {
      sourceRowNumber,
      name: fullName || `Unidentified row ${sourceRowNumber}`,
      record,
      aics: null,
      tupad: null,
      familyMembers: [],
      fingerprint: record.rowFingerprint,
    };
  }

  let firstName: string;
  let middleName: string | null;
  let lastName: string;
  let extensionName: string | null;
  let birthdate: string | null;
  let sex: string | null;
  let civilStatus: string | null;
  let region: string | null = null;
  let province: string | null;
  let cityMunicipality: string | null;
  let barangay: string | null;
  let district: string | null = null;
  let streetPurok: string | null = null;
  let contactNumber: string | null;
  let recordDate: string | null = null;
  let aics: ParsedRow['aics'] = null;
  let tupad: ParsedRow['tupad'] = null;
  const familyMembers: FamilyMember[] = [];

  if (program === 'TUPAD') {
    firstName = text(values[1]).slice(0, 100);
    middleName = nullableText(values[2], 100);
    lastName = text(values[3]).slice(0, 100);
    extensionName = nullableText(values[4], 20);
    birthdate = parseDate(values[5]);
    barangay = nullableText(values[6], 100);
    cityMunicipality = nullableText(values[7], 100);
    province = nullableText(values[8], 100);
    district = nullableText(values[9], 100);
    contactNumber = nullableText(values[12], 32);
    sex = normalizeSex(values[16]);
    civilStatus = nullableText(values[17], 20);
    tupad = {
      idType: nullableText(values[10], 64),
      idNumber: nullableText(values[11]),
      epaymentAccount: nullableText(values[13]),
      beneficiaryType: nullableText(values[14], 100),
      occupation: nullableText(values[15], 150),
      averageMonthlyIncome: parseMoney(values[19]),
      dependentRaw: nullableText(values[20]),
      wantsWageOrSelfEmployment: parsePreference(values[21]),
      skillsTrainingNeeded: nullableText(values[22]),
      relationshipToDependentRaw: nullableText(values[23]),
    };
  } else {
    const relationshipColumn = labels.findIndex((label) =>
      normalizeHeader(label).includes('relationshiptobeneficiary'),
    );
    const aicsColumnOffset = relationshipColumn - AICS_RELATIONSHIP_COLUMN;
    const aicsValue = (columnIndex: number): CellValue =>
      values[columnIndex + aicsColumnOffset];
    const familyMemberColumns = labels.flatMap((label, index) =>
      normalizeHeader(label).includes('familymember') ? [index] : [],
    );

    lastName = text(values[2]).slice(0, 100);
    firstName = text(values[3]).slice(0, 100);
    middleName = nullableText(values[4], 100);
    extensionName = nullableText(values[5], 20);
    region = nullableText(values[6], 100);
    province = nullableText(values[7], 100);
    cityMunicipality = nullableText(values[8], 100);
    barangay = nullableText(values[9], 100);
    streetPurok = nullableText(values[10], 200);
    contactNumber = nullableText(values[11], 32);
    recordDate = parseDate(values[1]);
    birthdate = parseDateParts(values[12], values[13], values[14]);
    sex = normalizeSex(values[16]);
    civilStatus = nullableText(values[17], 20);

    const beneficiarySex = normalizeSex(aicsValue(30));
    const householdValue = parseNumber(values[18]);
    const householdCount =
      householdValue !== null &&
      Number.isInteger(householdValue) &&
      householdValue <= 2_147_483_647
        ? householdValue
        : null;
    const salary = parseMoney(values[20]);
    aics = {
      householdMemberCount:
        householdCount === null || !Number.isInteger(householdCount)
          ? null
          : householdCount,
      occupation: nullableText(values[19], 150),
      salary,
      relationshipToBeneficiary: nullableText(aicsValue(21), 64),
      beneficiaryLastName: nullableText(aicsValue(22), 100),
      beneficiaryFirstName: nullableText(aicsValue(23), 100),
      beneficiaryMiddleName: nullableText(aicsValue(24), 100),
      beneficiaryExtensionName: nullableText(aicsValue(25), 20),
      beneficiaryBirthdate: parseDateParts(
        aicsValue(26),
        aicsValue(27),
        aicsValue(28),
      ),
      beneficiarySex,
      beneficiaryCivilStatus: nullableText(aicsValue(31), 20),
    };
    for (const index of familyMemberColumns) {
      const familyText = text(values[index]);
      if (!familyText) continue;
      const member = parseFamilyMember(familyText);
      if (member) familyMembers.push(member);
    }
  }

  const firstNameNorm = normalize(firstName);
  const lastNameNorm = normalize(lastName);
  const fullNameNorm = normalize(
    [firstName, middleName, lastName, extensionName].filter(Boolean).join(' '),
  ).slice(0, 320);
  const contactNumberNorm = contactNumber?.replace(/\D/g, '') || null;
  const fingerprint = recordFingerprint(program, {
    fullNameNorm,
    birthdate,
    recordDate,
    barangay,
    cityMunicipality,
    contactNumberNorm,
  });

  return {
    sourceRowNumber,
    name:
      [firstName, middleName, lastName, extensionName]
        .filter(Boolean)
        .join(' ') || `Unidentified row ${sourceRowNumber}`,
    record: {
      program,
      recordDate,
      lastName,
      firstName,
      middleName,
      extensionName,
      lastNameNorm,
      firstNameNorm,
      fullNameNorm,
      birthdate,
      sex,
      civilStatus,
      region,
      province,
      cityMunicipality,
      barangay,
      district,
      streetPurok,
      contactNumber,
      contactNumberNorm,
      rowFingerprint: fingerprint,
      raw: rawRow(program, labels, values, sourceRowNumber),
    },
    aics,
    tupad,
    familyMembers,
    fingerprint,
  };
}

function parseWorksheet(
  program: Program,
  worksheet: ExcelJS.Worksheet,
  dataStartRow: number,
  labels: string[],
): ParsedSheet {
  if (
    worksheet.rowCount > MAX_ROWS + 1_000 ||
    worksheet.actualColumnCount > MAX_COLUMNS ||
    worksheet.actualRowCount * worksheet.actualColumnCount > MAX_POPULATED_CELLS
  ) {
    throw new AppError(
      'VALIDATION',
      'This worksheet exceeds the supported size limits. Split it into smaller sheets and try again.',
    );
  }

  const rows: ParsedRow[] = [];
  for (
    let rowNumber = dataStartRow;
    rowNumber <= worksheet.rowCount;
    rowNumber += 1
  ) {
    const row = worksheet.getRow(rowNumber);
    const values = Array.from(
      { length: worksheet.actualColumnCount },
      (_, index) => cellValue(row.getCell(index + 1)),
    );
    if (values.every((value) => !text(value))) continue;
    const parsedRow = createParsedRow(program, labels, values, rowNumber);
    rows.push(parsedRow);
    if (rows.length > MAX_ROWS) {
      throw new AppError(
        'VALIDATION',
        `A sheet may contain no more than ${MAX_ROWS.toLocaleString()} data rows.`,
      );
    }
  }

  return { name: worksheet.name, headers: labels, rows };
}

async function getEncryptionKey(): Promise<Buffer> {
  if (cachedEncryptionKey) return cachedEncryptionKey;
  if (!safeStorage.isEncryptionAvailable()) {
    throw new AppError(
      'INTERNAL',
      'Secure operating-system storage is unavailable. TUPAD import was stopped.',
    );
  }

  const directory = join(app.getPath('userData'), 'security');
  const keyPath = join(directory, 'bms-data-key.bin');
  if (existsSync(keyPath)) {
    try {
      const decoded = safeStorage.decryptString(readFileSync(keyPath));
      const key = Buffer.from(decoded, 'base64');
      if (key.length !== 32)
        throw new Error('Stored key has an invalid length.');
      cachedEncryptionKey = key;
      return key;
    } catch {
      throw new AppError(
        'INTERNAL',
        'The protected database encryption key could not be read. Import was stopped to protect existing data.',
      );
    }
  }

  const [existingEncryptedRecord] = await getDatabase()
    .select({ recordId: tupadDetails.recordId })
    .from(tupadDetails)
    .where(
      or(
        isNotNull(tupadDetails.idNumberEncrypted),
        isNotNull(tupadDetails.epaymentAccountEncrypted),
      ),
    )
    .limit(1);
  if (existingEncryptedRecord) {
    throw new AppError(
      'INTERNAL',
      'The protected database encryption key is missing. Import was stopped to avoid making existing encrypted data unreadable.',
    );
  }

  mkdirSync(directory, { recursive: true });
  const key = randomBytes(32);
  writeFileSync(keyPath, safeStorage.encryptString(key.toString('base64')), {
    flag: 'wx',
    mode: 0o600,
  });
  cachedEncryptionKey = key;
  return key;
}

function encryptSensitive(value: string, key: Buffer): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([
    cipher.update(value, 'utf8'),
    cipher.final(),
  ]);
  return [
    iv.toString('base64'),
    cipher.getAuthTag().toString('base64'),
    encrypted.toString('base64'),
  ].join('.');
}

function hashSensitive(value: string, key: Buffer): string {
  return createHmac('sha256', key)
    .update(value.trim().toLowerCase())
    .digest('hex');
}

function cleanupStagedImports(): void {
  const oldestAllowed = Date.now() - STAGE_TTL_MS;
  for (const [id, staged] of stagedImports) {
    if (staged.createdAt < oldestAllowed) stagedImports.delete(id);
  }
}

function getStaged(id: string, userId: string): StagedImport {
  cleanupStagedImports();
  const staged = stagedImports.get(id);
  if (!staged || staged.userId !== userId) {
    throw new AppError(
      'NOT_FOUND',
      'This workbook preview has expired. Select the file again.',
    );
  }
  return staged;
}

function canonicalFileName(fileName: string): string {
  return basename(fileName).trim().toLowerCase();
}

function importedFileCondition(fileName: string, fileSha256: string) {
  const normalizedFileName = canonicalFileName(fileName);
  const storedFileName = sql`lower(trim(${importBatches.fileName}))`;
  return and(
    eq(importBatches.status, 'committed'),
    or(
      eq(importBatches.fileSha256, fileSha256),
      sql`(
        ${storedFileName} = ${normalizedFileName}
        OR (
          right(${storedFileName}, length(${normalizedFileName})) = ${normalizedFileName}
          AND substr(
            ${storedFileName},
            length(${storedFileName}) - length(${normalizedFileName}),
            1
          ) IN ('/', chr(92))
        )
      )`,
    ),
  );
}

function alreadyImportedFileError(
  fileName: string,
  existing: { fileName: string | null; program: string },
): AppError {
  const sameName =
    existing.fileName &&
    canonicalFileName(existing.fileName) === canonicalFileName(fileName);
  const description = sameName
    ? `The file "${basename(fileName)}" has already been imported as ${existing.program}.`
    : `This workbook has already been imported${existing.fileName ? ` as "${existing.fileName}"` : ''} (${existing.program}).`;
  return new AppError('CONFLICT', description);
}

async function insertInChunks<T>(
  rows: T[],
  insert: (chunk: T[]) => Promise<unknown>,
): Promise<void> {
  const chunkSize = 500;
  for (let offset = 0; offset < rows.length; offset += chunkSize) {
    await insert(rows.slice(offset, offset + chunkSize));
  }
}

async function stageWorkbook(
  program: Program,
  user: SessionUser | null,
  fileName: string,
  file: Uint8Array,
) {
  const administrator = requireAdministrator(user);
  if (!fileName.toLowerCase().endsWith('.xlsx')) {
    throw new AppError('VALIDATION', 'Only .xlsx workbooks are supported.');
  }
  if (file.byteLength > MAX_FILE_BYTES) {
    throw new AppError('VALIDATION', 'Workbook must be 20 MB or smaller.');
  }

  const sourceFileName = basename(fileName).trim();
  const fileSha256 = createHash('sha256').update(file).digest('hex');
  const [existingImport] = await getDatabase()
    .select({
      fileName: importBatches.fileName,
      program: importBatches.program,
    })
    .from(importBatches)
    .where(importedFileCondition(sourceFileName, fileSha256))
    .limit(1);
  if (existingImport)
    throw alreadyImportedFileError(sourceFileName, existingImport);

  const workbook = new ExcelJS.Workbook();
  const workbookBuffer = new ArrayBuffer(file.byteLength);
  new Uint8Array(workbookBuffer).set(file);
  try {
    await workbook.xlsx.load(workbookBuffer);
  } catch {
    throw new AppError(
      'VALIDATION',
      'The selected file could not be read as a valid Excel workbook.',
    );
  }
  if (workbook.worksheets.length > MAX_WORKSHEETS) {
    throw new AppError(
      'VALIDATION',
      `A workbook may contain no more than ${MAX_WORKSHEETS} worksheets.`,
    );
  }
  const sheets = new Map<string, ParsedSheet>();
  for (const worksheet of workbook.worksheets) {
    const dataStartRow = findDataStartRow(worksheet);
    if (!dataStartRow) continue;
    const labels = headerLabels(worksheet, dataStartRow);
    if (!matchesTemplate(program, labels)) continue;
    sheets.set(
      worksheet.name,
      parseWorksheet(program, worksheet, dataStartRow, labels),
    );
  }
  if (!sheets.size) {
    throw new AppError(
      'VALIDATION',
      `No worksheet matched the expected ${program} template. Check the header rows and column order.`,
    );
  }

  const batchId = randomUUID();
  const staged: StagedImport = {
    id: batchId,
    program,
    userId: administrator.userId,
    fileName: sourceFileName,
    fileSha256,
    createdAt: Date.now(),
    sheets,
    selectedSheet: null,
  };
  stagedImports.set(batchId, staged);
  cleanupStagedImports();
  return {
    cancelled: false as const,
    batchId,
    program,
    fileName: staged.fileName,
    sheets: [...sheets.values()].map((sheet) => ({
      name: sheet.name,
      rows: sheet.rows.length,
    })),
  };
}

export function registerImportHandlers(defineHandler: DefineHandler): void {
  defineHandler('import:select-file', {
    adminOnly: true,
    audited: true,
    run: async ({ program }, { user }) => {
      const administrator = requireAdministrator(user);
      const selected = await dialog.showOpenDialog({
        title: `Select ${program} Excel workbook`,
        properties: ['openFile'],
        filters: [{ name: 'Excel workbook', extensions: ['xlsx'] }],
      });
      if (selected.canceled || !selected.filePaths[0])
        return { cancelled: true };

      const filePath = selected.filePaths[0];
      const fileInfo = await stat(filePath);
      if (fileInfo.size > MAX_FILE_BYTES) {
        throw new AppError('VALIDATION', 'Workbook must be 20 MB or smaller.');
      }
      const file = await readFile(filePath);
      return stageWorkbook(program, administrator, filePath, file);
    },
  });

  defineHandler('import:drop-file', {
    adminOnly: true,
    audited: true,
    run: async ({ program, fileName, content }, { user }) =>
      stageWorkbook(program, user, fileName, Buffer.from(content)),
  });

  defineHandler('import:preview', {
    adminOnly: true,
    audited: true,
    run: async ({ batchId, sheetName }, { user }) => {
      const administrator = requireAdministrator(user);
      const staged = getStaged(batchId, administrator.userId);
      const sheet = staged.sheets.get(sheetName);
      if (!sheet)
        throw new AppError(
          'NOT_FOUND',
          'The selected worksheet is not available.',
        );
      staged.selectedSheet = sheetName;
      const rows: PreviewRow[] = sheet.rows.map((row) => ({
        sourceRowNumber: row.sourceRowNumber,
        name: row.name,
        birthdate: row.record.birthdate,
        barangay: row.record.barangay,
      }));
      return {
        batchId,
        program: staged.program,
        fileName: staged.fileName,
        sheetName,
        rowCount: rows.length,
        rows: rows.slice(0, 50),
        hasMore: rows.length > 50,
      };
    },
  });

  defineHandler('import:commit', {
    adminOnly: true,
    audited: true,
    audit: {
      entityType: 'import_batch',
      entityId: (_input, data) => {
        const batchId = auditObject(data).batchId;
        return typeof batchId === 'string' ? batchId : null;
      },
      details: (input, data) => ({
        program: auditObject(data).program,
        imported: auditObject(data).imported,
        batchNumber: input.batchNumber ?? null,
      }),
    },
    run: async ({ batchId, batchNumber }, { user }) => {
      const administrator = requireAdministrator(user);
      const staged = getStaged(batchId, administrator.userId);
      const tracksBatchNumber =
        staged.program === 'AICS' || staged.program === 'TUPAD';
      if (tracksBatchNumber && !batchNumber) {
        throw new AppError(
          'VALIDATION',
          'Enter a batch number for AICS or TUPAD imports.',
        );
      }
      if (!staged.selectedSheet) {
        throw new AppError(
          'VALIDATION',
          'Preview the worksheet before importing.',
        );
      }
      const sheet = staged.sheets.get(staged.selectedSheet);
      if (!sheet)
        throw new AppError(
          'NOT_FOUND',
          'The selected worksheet is not available.',
        );
      const key =
        staged.program === 'TUPAD' && sheet.rows.length > 0
          ? await getEncryptionKey()
          : null;
      const result = await getDatabase().transaction(async (tx) => {
        const importIdentityLocks = [
          `filename:${canonicalFileName(staged.fileName)}`,
          `sha256:${staged.fileSha256}`,
        ].sort();
        for (const lockKey of importIdentityLocks) {
          await tx.execute(
            sql`select pg_advisory_xact_lock(41395, hashtext(${lockKey}))`,
          );
        }
        const [existingImport] = await tx
          .select({
            fileName: importBatches.fileName,
            program: importBatches.program,
          })
          .from(importBatches)
          .where(importedFileCondition(staged.fileName, staged.fileSha256))
          .limit(1);
        if (existingImport)
          throw alreadyImportedFileError(staged.fileName, existingImport);

        const [batch] = await tx
          .insert(importBatches)
          .values({
            program: staged.program,
            ...(tracksBatchNumber ? { batchNumber } : {}),
            sourceType: 'file',
            fileName: staged.fileName,
            fileSha256: staged.fileSha256,
            sheetName: staged.selectedSheet,
            mapping: {
              template: `${staged.program.toLowerCase()}_template_v1`,
            },
            mode: 'all',
            status: 'staged',
            importedBy: administrator.userId,
          })
          .returning({ id: importBatches.id });
        if (!batch)
          throw new AppError('INTERNAL', 'Import batch could not be created.');

        let imported = 0;
        for (const row of sheet.rows) {
          const [record] = await tx
            .insert(beneficiaryRecords)
            .values({
              ...row.record,
              createdBy: administrator.userId,
              importBatchId: batch.id,
              sourceRowNumber: row.sourceRowNumber,
            })
            .returning({ id: beneficiaryRecords.id });

          if (!record)
            throw new AppError(
              'INTERNAL',
              'Imported record could not be saved.',
            );

          if (row.aics) {
            await tx
              .insert(aicsDetails)
              .values({ ...row.aics, recordId: record.id });
            if (row.familyMembers.length) {
              await insertInChunks(
                row.familyMembers.map((member) => ({
                  ...member,
                  recordId: record.id,
                })),
                (chunk) => tx.insert(aicsFamilyMembers).values(chunk),
              );
            }
          }

          if (row.tupad && key) {
            const idNumber = row.tupad.idNumber;
            const epaymentAccount = row.tupad.epaymentAccount;
            await tx.insert(tupadDetails).values({
              recordId: record.id,
              idType: row.tupad.idType,
              idNumberEncrypted: idNumber
                ? encryptSensitive(idNumber, key)
                : null,
              idNumberHash: idNumber ? hashSensitive(idNumber, key) : null,
              epaymentAccountEncrypted: epaymentAccount
                ? encryptSensitive(epaymentAccount, key)
                : null,
              beneficiaryType: row.tupad.beneficiaryType,
              occupation: row.tupad.occupation,
              averageMonthlyIncome: row.tupad.averageMonthlyIncome,
              dependentRaw: row.tupad.dependentRaw,
              relationshipToDependentRaw: row.tupad.relationshipToDependentRaw,
              wantsWageOrSelfEmployment: row.tupad.wantsWageOrSelfEmployment,
              skillsTrainingNeeded: row.tupad.skillsTrainingNeeded,
            });
          }
          imported += 1;
        }

        await tx
          .update(importBatches)
          .set({
            status: 'committed',
            totals: {
              total: sheet.rows.length,
              imported,
            },
            committedAt: new Date(),
          })
          .where(eq(importBatches.id, batch.id));
        return {
          batchId: batch.id,
          status: 'committed',
          imported,
          program: staged.program,
        };
      });

      stagedImports.delete(batchId);
      return result;
    },
  });
}

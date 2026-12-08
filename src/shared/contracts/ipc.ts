import { z } from 'zod';
import { CHANNELS } from './channels';
import { validateProgramRecordFields } from './record-validation';

export const programSchema = z.enum([
  'AICS',
  'TUPAD',
  'RECRUITMENT_ACTIVITY',
  'LIVELIHOOD',
  'EDUCATIONAL_ASSISTANCE',
]);
export const programFilterSchema = z.enum([
  'ALL',
  'AICS',
  'TUPAD',
  'RECRUITMENT_ACTIVITY',
  'LIVELIHOOD',
  'EDUCATIONAL_ASSISTANCE',
]);
export type Program = z.infer<typeof programSchema>;
export type ProgramFilter = z.infer<typeof programFilterSchema>;
export const recordStatusSchema = z.enum([
  'pending',
  'under_review',
  'approved',
  'released',
  'claimed',
  'denied',
]);

/** Every IPC channel the renderer may call. Nothing outside this map is reachable. */
export const ipcContracts = {
  'system:status': { input: z.object({}), public: true },
  'auth:setup-status': { input: z.object({}), public: true },
  'auth:setup-admin': {
    input: z.object({
      fullName: z.string().trim().min(2).max(200),
      username: z
        .string()
        .trim()
        .min(3)
        .max(64)
        .regex(/^[a-zA-Z0-9._-]+$/),
      password: z.string().min(12).max(256),
    }),
    public: true,
  },
  'auth:login': {
    input: z.object({
      username: z.string().trim().min(1).max(64),
      password: z.string().min(1).max(256),
    }),
    public: true,
  },
  'auth:logout': { input: z.object({}), public: true },
  'auth:session': { input: z.object({}), public: true },

  // Search is available to every signed-in user.
  'records:search': {
    input: z.object({
      query: z.string().trim().max(200).default(''),
      program: programFilterSchema.default('ALL'),
      municipality: z.string().trim().max(100).optional(),
      barangay: z.string().trim().max(100).optional(),
      fromDate: z.string().date().optional(),
      toDate: z.string().date().optional(),
      batchNumber: z.string().trim().max(32).optional(),
      page: z.number().int().min(1).default(1),
      pageSize: z.number().int().min(10).max(200).default(50),
    }),
    public: false,
  },
  'records:get': { input: z.object({ id: z.string().uuid() }), public: false },
  'records:batches': {
    input: z.object({ program: programSchema }),
    public: false,
  },
  'records:create': {
    input: z
      .object({
        program: programSchema,
        fullName: z.string().trim().min(2).max(320),
        address: z.string().trim().max(500).default(''),
        recordDate: z.string().date(),
        status: recordStatusSchema.default('pending'),
        details: z.record(z.string(), z.string().max(2000)).default({}),
      })
      .superRefine((input, context) => {
        for (const issue of validateProgramRecordFields(
          input.program,
          input.address,
          input.details,
        )) {
          context.addIssue({
            code: 'custom',
            path:
              issue.field === 'address'
                ? ['address']
                : ['details', issue.detailKey],
            message: issue.message,
          });
        }
      }),
    public: false,
  },
  'records:update': {
    input: z.object({
      id: z.string().uuid(),
      fullName: z.string().trim().min(2).max(320),
      address: z.string().trim().max(500).default(''),
      recordDate: z.string().date(),
      status: recordStatusSchema,
      details: z.record(z.string(), z.string().max(2000)).default({}),
    }),
    public: false,
  },
  'records:delete': {
    input: z.object({ id: z.string().uuid() }),
    public: false,
  },
  'records:export': {
    input: z.object({
      program: programFilterSchema,
      page: z.number().int().min(1).max(100_000),
      rows: z
        .array(
          z.object({
            name: z.string().max(320),
            program: programSchema,
            address: z.string().max(500).nullable(),
            streetPurok: z.string().max(200).nullable(),
            birthdate: z.string().max(32).nullable(),
            cityMunicipality: z.string().max(100).nullable(),
            barangay: z.string().max(100).nullable(),
            recordDate: z.string().max(32).nullable(),
            status: z.string().max(32),
            batchNumber: z.string().max(32).nullable(),
            programDetails: z
              .record(z.string().max(100), z.string().max(2000).nullable())
              .refine((details) => Object.keys(details).length <= 32),
          }),
        )
        .min(1)
        .max(200),
    }),
    public: false,
  },
  'records:print': {
    input: z.object({
      program: programFilterSchema,
      recordCount: z.number().int().min(1).max(200),
    }),
    public: false,
  },
  'audit:list': {
    input: z.object({
      page: z.number().int().min(1).default(1),
      pageSize: z.number().int().min(10).max(100).default(50),
    }),
    public: false,
  },
  'dashboard:summary': { input: z.object({}), public: false },

  'import:select-file': {
    input: z.object({ program: programSchema }),
    public: false,
  },
  'import:drop-file': {
    input: z.object({
      program: programSchema,
      fileName: z.string().trim().min(1).max(260),
      content: z
        .instanceof(ArrayBuffer)
        .refine(
          (content) => content.byteLength <= 20 * 1024 * 1024,
          'Workbook must be 20 MB or smaller.',
        ),
    }),
    public: false,
  },
  'import:preview': {
    input: z.object({
      batchId: z.string().uuid(),
      sheetName: z.string().trim().min(1).max(200),
    }),
    public: false,
  },
  'import:commit': {
    input: z.object({
      batchId: z.string().uuid(),
      batchNumber: z.string().trim().min(1).max(32).optional(),
    }),
    public: false,
  },
  'import:history': { input: z.object({}), public: false },
  'users:list': { input: z.object({}), public: false },
  'users:create': {
    input: z.object({
      fullName: z.string().trim().min(2).max(200),
      username: z
        .string()
        .trim()
        .min(3)
        .max(64)
        .regex(/^[a-zA-Z0-9._-]+$/),
      password: z.string().min(12).max(256),
      role: z.enum(['admin', 'staff']),
    }),
    public: false,
  },
  'users:update': {
    input: z.object({
      userId: z.string().uuid(),
      fullName: z.string().trim().min(2).max(200),
      username: z
        .string()
        .trim()
        .min(3)
        .max(64)
        .regex(/^[a-zA-Z0-9._-]+$/),
      role: z.enum(['admin', 'staff']),
      isActive: z.boolean(),
    }),
    public: false,
  },
  'users:reset-password': {
    input: z.object({
      userId: z.string().uuid(),
      password: z.string().min(12).max(256),
    }),
    public: false,
  },
} as const satisfies Record<IpcChannel, { input: z.ZodType; public: boolean }>;

export type IpcChannel = (typeof CHANNELS)[number];
export type IpcInput<C extends IpcChannel> = z.infer<
  (typeof ipcContracts)[C]['input']
>;

export type IpcErrorCode =
  | 'VALIDATION'
  | 'UNAUTHENTICATED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'INTERNAL';

export type IpcResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: { code: IpcErrorCode; message: string } };

export { CHANNELS };

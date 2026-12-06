import { z } from 'zod';
import { CHANNELS } from './channels';

export const programSchema = z.enum(['AICS', 'TUPAD']);
export const programFilterSchema = z.enum(['ALL', 'AICS', 'TUPAD']);
export type Program = z.infer<typeof programSchema>;
export type ProgramFilter = z.infer<typeof programFilterSchema>;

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
      page: z.number().int().min(1).default(1),
      pageSize: z.number().int().min(10).max(200).default(50),
    }),
    public: false,
  },
  'records:get': { input: z.object({ id: z.string().uuid() }), public: false },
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

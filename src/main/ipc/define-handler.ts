import {
  ipcContracts,
  type IpcChannel,
  type IpcErrorCode,
  type IpcInput,
  type IpcResult,
} from '@shared/contracts/ipc';
import { ipcMain, type IpcMainInvokeEvent } from 'electron';
import { ZodError } from 'zod';
import type {
  SessionStore,
  SessionUser,
} from '../infrastructure/session-store';

export class AppError extends Error {
  constructor(
    public readonly code: IpcErrorCode,
    message: string,
  ) {
    super(message);
  }
}

export interface AuditEntry {
  userId: string | null;
  actorName: string | null;
  actorUsername: string | null;
  action: string;
  channel: string;
  result: 'success' | 'failure';
  entityType?: string | null;
  entityId?: string | null;
  details?: Record<string, unknown> | null;
}
export type AuditSink = (entry: AuditEntry) => Promise<void>;

export function auditObject(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export interface HandlerContext {
  user: SessionUser | null;
  sessions: SessionStore;
  event: IpcMainInvokeEvent;
}

interface Deps {
  sessions: SessionStore;
  audit: AuditSink;
  validateSession: (user: SessionUser) => Promise<SessionUser | null>;
  /** Only accept calls from our own renderer frame. */
  isTrustedSender: (event: IpcMainInvokeEvent) => boolean;
}

/**
 * Single choke point for every IPC call:
 * sender check -> Zod validation -> session check -> admin check -> service -> audit.
 * A handler cannot be registered without going through this path.
 */
export function createHandlerFactory(deps: Deps) {
  return function defineHandler<C extends IpcChannel, R>(
    channel: C,
    opts: {
      /** Only administrators may call this channel. */
      adminOnly?: boolean;
      audited?: boolean | 'failure';
      audit?: {
        entityType?: string;
        entityId?: (input: IpcInput<C>, data: unknown) => string | null;
        details?: (
          input: IpcInput<C>,
          data: unknown,
        ) => Record<string, unknown>;
        failureDetails?: (input: IpcInput<C>) => Record<string, unknown>;
      };
      run: (input: IpcInput<C>, ctx: HandlerContext) => Promise<R>;
    },
  ): void {
    const contract = ipcContracts[channel];

    ipcMain.handle(channel, async (event, raw): Promise<IpcResult<R>> => {
      let userId: string | null = null;
      let user: SessionUser | null = null;
      let input: IpcInput<C> | null = null;
      try {
        if (!deps.isTrustedSender(event))
          throw new AppError('FORBIDDEN', 'Untrusted sender.');

        input = contract.input.parse(raw ?? {}) as IpcInput<C>;

        user = deps.sessions.touch();
        if (user && (!contract.public || channel === 'auth:session')) {
          const currentUser = await deps.validateSession(user);
          if (!currentUser) {
            deps.sessions.destroy();
            user = null;
          } else {
            user = currentUser;
            deps.sessions.updateUser(currentUser);
          }
        }
        userId = user?.userId ?? null;
        if (!contract.public && !user)
          throw new AppError('UNAUTHENTICATED', 'Please sign in.');
        if (opts.adminOnly && user?.role !== 'admin') {
          throw new AppError(
            'FORBIDDEN',
            'Only an administrator can perform this action.',
          );
        }

        const data = await opts.run(input, {
          user,
          sessions: deps.sessions,
          event,
        });
        if (opts.audited === true) {
          await deps.audit({
            userId,
            actorName: user?.fullName ?? null,
            actorUsername: user?.username ?? null,
            action: channel,
            channel,
            result: 'success',
            entityType: opts.audit?.entityType ?? null,
            entityId: opts.audit?.entityId?.(input, data) ?? null,
            details: opts.audit?.details?.(input, data) ?? null,
          });
        }
        return { ok: true, data };
      } catch (err) {
        if (opts.audited) {
          const failureDetails = input
            ? (opts.audit?.failureDetails?.(input) ?? null)
            : null;
          await deps
            .audit({
              userId,
              actorName: user?.fullName ?? null,
              actorUsername: user?.username ?? null,
              action: channel,
              channel,
              result: 'failure',
              details: failureDetails,
            })
            .catch(() => undefined);
        }
        if (err instanceof ZodError) {
          return {
            ok: false,
            error: {
              code: 'VALIDATION',
              message: err.issues[0]?.message ?? 'Invalid input.',
            },
          };
        }
        if (err instanceof AppError) {
          return { ok: false, error: { code: err.code, message: err.message } };
        }
        console.error(`[ipc:${channel}]`, err);
        return {
          ok: false,
          error: { code: 'INTERNAL', message: 'An unexpected error occurred.' },
        };
      }
    });
  };
}

import {
   ipcContracts,
   type IpcChannel,
   type IpcErrorCode,
   type IpcInput,
   type IpcResult
} from '@shared/contracts/ipc'
import { ipcMain, type IpcMainInvokeEvent } from 'electron'
import { ZodError } from 'zod'
import type { SessionStore, SessionUser } from '../infrastructure/session-store'

export class AppError extends Error {
  constructor(
    public readonly code: IpcErrorCode,
    message: string
  ) {
    super(message)
  }
}

export interface AuditEntry {
  userId: string | null
  action: string
  channel: string
  result: 'success' | 'failure'
}
export type AuditSink = (entry: AuditEntry) => Promise<void>

export interface HandlerContext {
  user: SessionUser | null
  sessions: SessionStore
  event: IpcMainInvokeEvent
}

interface Deps {
  sessions: SessionStore
  audit: AuditSink
  /** Only accept calls from our own renderer frame. */
  isTrustedSender: (event: IpcMainInvokeEvent) => boolean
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
      adminOnly?: boolean
      audited?: boolean
      run: (input: IpcInput<C>, ctx: HandlerContext) => Promise<R>
    }
  ): void {
    const contract = ipcContracts[channel]

    ipcMain.handle(channel, async (event, raw): Promise<IpcResult<R>> => {
      let userId: string | null = null
      try {
        if (!deps.isTrustedSender(event)) throw new AppError('FORBIDDEN', 'Untrusted sender.')

        const input = contract.input.parse(raw ?? {}) as IpcInput<C>

        const user = deps.sessions.touch()
        userId = user?.userId ?? null
        if (!contract.public && !user) throw new AppError('UNAUTHENTICATED', 'Please sign in.')
        if (opts.adminOnly && user?.role !== 'admin') {
          throw new AppError('FORBIDDEN', 'Only an administrator can perform this action.')
        }

        const data = await opts.run(input, { user, sessions: deps.sessions, event })
        if (opts.audited) {
          await deps.audit({ userId, action: channel, channel, result: 'success' })
        }
        return { ok: true, data }
      } catch (err) {
        if (opts.audited) {
          await deps
            .audit({ userId, action: channel, channel, result: 'failure' })
            .catch(() => undefined)
        }
        if (err instanceof ZodError) {
          return { ok: false, error: { code: 'VALIDATION', message: err.issues[0]?.message ?? 'Invalid input.' } }
        }
        if (err instanceof AppError) {
          return { ok: false, error: { code: err.code, message: err.message } }
        }
        console.error(`[ipc:${channel}]`, err)
        return { ok: false, error: { code: 'INTERNAL', message: 'An unexpected error occurred.' } }
      }
    })
  }
}
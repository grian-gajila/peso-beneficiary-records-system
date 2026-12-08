import { hash } from '@node-rs/argon2';
import { and, eq, ne, sql } from 'drizzle-orm';
import { getDatabase } from '../database/client';
import { users } from '../database/schema';
import type { SessionUser } from '../infrastructure/session-store';
import {
  AppError,
  auditObject,
  type createHandlerFactory,
} from '../ipc/define-handler';

type DefineHandler = ReturnType<typeof createHandlerFactory>;

function requireAdministrator(user: SessionUser | null): SessionUser {
  if (!user || user.role !== 'admin') {
    throw new AppError('FORBIDDEN', 'Only an administrator can manage users.');
  }
  return user;
}

function isUniqueConstraintViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === '23505'
  );
}

export function registerUserHandlers(defineHandler: DefineHandler): void {
  defineHandler('users:list', {
    adminOnly: true,
    audited: true,
    run: async (_input, { user }) => {
      requireAdministrator(user);
      return getDatabase()
        .select({
          id: users.id,
          fullName: users.fullName,
          username: users.username,
          role: users.role,
          isActive: users.isActive,
          createdAt: users.createdAt,
          updatedAt: users.updatedAt,
        })
        .from(users)
        .orderBy(users.username);
    },
  });

  defineHandler('users:create', {
    adminOnly: true,
    audited: true,
    audit: {
      entityType: 'user',
      entityId: (_input, data) => {
        const userId = auditObject(data).userId;
        return typeof userId === 'string' ? userId : null;
      },
      details: (input) => ({
        fullName: input.fullName,
        role: input.role,
      }),
    },
    run: async (input, { user }) => {
      requireAdministrator(user);
      const passwordHash = await hash(input.password);
      const created = await getDatabase().transaction(async (tx) => {
        await tx.execute(sql`select pg_advisory_xact_lock(1784621302)`);
        const [result] = await tx
          .insert(users)
          .values({
            fullName: input.fullName,
            username: input.username.toLowerCase(),
            passwordHash,
            role: input.role,
          })
          .onConflictDoNothing({ target: users.username })
          .returning({ id: users.id });
        return result;
      });

      if (!created) {
        throw new AppError('CONFLICT', 'That username is already in use.');
      }
      return { userId: created.id };
    },
  });

  defineHandler('users:update', {
    adminOnly: true,
    audited: true,
    audit: {
      entityType: 'user',
      entityId: (_input, data) => {
        const userId = auditObject(data).userId;
        return typeof userId === 'string' ? userId : null;
      },
      details: (_input, data) => {
        const result = auditObject(data);
        return {
          fullName: result.fullName,
          role: result.role,
          isActive: result.isActive,
        };
      },
    },
    run: async (input, { user, sessions }) => {
      const administrator = requireAdministrator(user);
      let updated: {
        userId: string;
        fullName: string;
        username: string;
        role: 'admin' | 'staff';
        isActive: boolean;
        securityVersion: number;
      };
      try {
        updated = await getDatabase().transaction(async (tx) => {
          await tx.execute(sql`select pg_advisory_xact_lock(1784621302)`);
          const [existing] = await tx
            .select({
              id: users.id,
              role: users.role,
              isActive: users.isActive,
              securityVersion: users.securityVersion,
            })
            .from(users)
            .where(eq(users.id, input.userId))
            .limit(1);

          if (!existing) {
            throw new AppError(
              'NOT_FOUND',
              'The selected user no longer exists.',
            );
          }
          if (
            existing.id === administrator.userId &&
            (input.role !== 'admin' || !input.isActive)
          ) {
            throw new AppError(
              'CONFLICT',
              'You cannot deactivate or remove administrator access from your own account.',
            );
          }

          const [usernameOwner] = await tx
            .select({ id: users.id })
            .from(users)
            .where(
              and(
                eq(users.username, input.username.toLowerCase()),
                ne(users.id, input.userId),
              ),
            )
            .limit(1);
          if (usernameOwner) {
            throw new AppError('CONFLICT', 'That username is already in use.');
          }

          const removesActiveAdmin =
            existing.role === 'admin' &&
            existing.isActive &&
            (input.role !== 'admin' || !input.isActive);
          if (removesActiveAdmin) {
            const activeAdmins = await tx
              .select({ id: users.id })
              .from(users)
              .where(and(eq(users.role, 'admin'), eq(users.isActive, true)));
            if (activeAdmins.length <= 1) {
              throw new AppError(
                'CONFLICT',
                'At least one active administrator must remain.',
              );
            }
          }

          const revokesSessions =
            existing.role !== input.role ||
            existing.isActive !== input.isActive;
          const [result] = await tx
            .update(users)
            .set({
              fullName: input.fullName,
              username: input.username.toLowerCase(),
              role: input.role,
              isActive: input.isActive,
              securityVersion: revokesSessions
                ? sql`${users.securityVersion} + 1`
                : users.securityVersion,
              updatedAt: new Date(),
            })
            .where(eq(users.id, input.userId))
            .returning({
              id: users.id,
              securityVersion: users.securityVersion,
            });

          if (!result) {
            throw new AppError(
              'NOT_FOUND',
              'The selected user no longer exists.',
            );
          }

          return {
            userId: result.id,
            fullName: input.fullName,
            username: input.username.toLowerCase(),
            role: input.role,
            isActive: input.isActive,
            securityVersion: result.securityVersion,
          };
        });
      } catch (error) {
        if (isUniqueConstraintViolation(error)) {
          throw new AppError('CONFLICT', 'That username is already in use.');
        }
        throw error;
      }

      if (updated.userId === administrator.userId) {
        sessions.updateUser({
          userId: updated.userId,
          fullName: updated.fullName,
          username: updated.username,
          role: updated.role,
          securityVersion: updated.securityVersion,
        });
      }
      return updated;
    },
  });

  defineHandler('users:reset-password', {
    adminOnly: true,
    audited: true,
    audit: {
      entityType: 'user',
      entityId: (_input, data) => {
        const userId = auditObject(data).userId;
        return typeof userId === 'string' ? userId : null;
      },
      details: () => ({ passwordReset: true }),
    },
    run: async ({ userId, password }, { user }) => {
      requireAdministrator(user);
      const passwordHash = await hash(password);
      const [updated] = await getDatabase()
        .update(users)
        .set({
          passwordHash,
          failedAttempts: 0,
          lockedUntil: null,
          securityVersion: sql`${users.securityVersion} + 1`,
          updatedAt: new Date(),
        })
        .where(eq(users.id, userId))
        .returning({ id: users.id });

      if (!updated) {
        throw new AppError('NOT_FOUND', 'The selected user no longer exists.');
      }
      return { userId: updated.id, passwordReset: true };
    },
  });
}

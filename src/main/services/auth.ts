import { hash, verify } from '@node-rs/argon2';
import { and, eq, sql } from 'drizzle-orm';
import { randomBytes } from 'node:crypto';
import { getDatabase } from '../database/client';
import { loginAttempts, users } from '../database/schema';
import { AppError, type createHandlerFactory } from '../ipc/define-handler';
import type { SessionUser } from '../infrastructure/session-store';

const LOCK_AFTER_FAILURES = 5;
const LOCK_DURATION_MS = 15 * 60 * 1000;
const dummyHash = hash(randomBytes(32).toString('hex'));

type DefineHandler = ReturnType<typeof createHandlerFactory>;

function publicUser(user: SessionUser) {
  return {
    userId: user.userId,
    username: user.username,
    fullName: user.fullName,
    role: user.role,
  };
}

export function registerAuthHandlers(defineHandler: DefineHandler): void {
  defineHandler('auth:setup-status', {
    run: async () => {
      const [existing] = await getDatabase()
        .select({ id: users.id })
        .from(users)
        .limit(1);
      return { needsSetup: !existing };
    },
  });

  defineHandler('auth:setup-admin', {
    audited: true,
    run: async (input, { sessions }) => {
      const passwordHash = await hash(input.password);
      const admin = await getDatabase().transaction(async (tx) => {
        await tx.execute(sql`select pg_advisory_xact_lock(1784621301)`);
        const [existing] = await tx
          .select({ id: users.id })
          .from(users)
          .limit(1);
        if (existing) {
          throw new AppError(
            'CONFLICT',
            'An account already exists. Sign in with an administrator account.',
          );
        }

        const [created] = await tx
          .insert(users)
          .values({
            fullName: input.fullName,
            username: input.username.toLowerCase(),
            passwordHash,
            role: 'admin',
          })
          .returning({
            userId: users.id,
            username: users.username,
            fullName: users.fullName,
            role: users.role,
            securityVersion: users.securityVersion,
          });
        if (!created) {
          throw new AppError(
            'INTERNAL',
            'Administrator account was not created.',
          );
        }
        return created;
      });

      const sessionUser: SessionUser = {
        userId: admin.userId,
        username: admin.username,
        fullName: admin.fullName,
        role: 'admin',
        securityVersion: admin.securityVersion,
      };
      sessions.create(sessionUser);
      return publicUser(sessionUser);
    },
  });

  defineHandler('auth:login', {
    audited: true,
    audit: {
      details: (input) => ({ username: input.username }),
      failureDetails: (input) => ({ username: input.username }),
    },
    run: async (input, { sessions }) => {
      const db = getDatabase();
      const username = input.username.toLowerCase();
      const [user] = await db
        .select()
        .from(users)
        .where(eq(users.username, username))
        .limit(1);

      if (!user || !user.isActive) {
        await verify(user?.passwordHash ?? (await dummyHash), input.password);
        await db.insert(loginAttempts).values({
          username,
          userId: user?.id ?? null,
          success: false,
          reason: user ? 'inactive' : 'unknown_user',
        });
        throw new AppError(
          'UNAUTHENTICATED',
          'Username or password is incorrect.',
        );
      }

      const now = new Date();
      if (user.lockedUntil && user.lockedUntil > now) {
        await db.insert(loginAttempts).values({
          username,
          userId: user.id,
          success: false,
          reason: 'locked',
        });
        throw new AppError(
          'UNAUTHENTICATED',
          'This account is temporarily locked. Try again later.',
        );
      }

      const validPassword = await verify(user.passwordHash, input.password);
      if (!validPassword) {
        const failures = user.lockedUntil ? 1 : user.failedAttempts + 1;
        await db
          .update(users)
          .set({
            failedAttempts: failures,
            lockedUntil:
              failures >= LOCK_AFTER_FAILURES
                ? new Date(now.getTime() + LOCK_DURATION_MS)
                : null,
            updatedAt: now,
          })
          .where(eq(users.id, user.id));
        await db.insert(loginAttempts).values({
          username,
          userId: user.id,
          success: false,
          reason: 'invalid_password',
        });
        throw new AppError(
          'UNAUTHENTICATED',
          'Username or password is incorrect.',
        );
      }

      await db
        .update(users)
        .set({ failedAttempts: 0, lockedUntil: null, updatedAt: now })
        .where(and(eq(users.id, user.id), eq(users.isActive, true)));
      await db.insert(loginAttempts).values({
        username,
        userId: user.id,
        success: true,
        reason: 'success',
      });

      if (user.role !== 'admin' && user.role !== 'staff') {
        throw new AppError('INTERNAL', 'This account has an unsupported role.');
      }
      const sessionUser: SessionUser = {
        userId: user.id,
        username: user.username,
        fullName: user.fullName,
        role: user.role,
        securityVersion: user.securityVersion,
      };
      sessions.create(sessionUser);
      return publicUser(sessionUser);
    },
  });

  defineHandler('auth:logout', {
    audited: true,
    run: async (_input, { sessions }) => {
      sessions.destroy();
      return { loggedOut: true };
    },
  });

  defineHandler('auth:session', {
    run: async (_input, { sessions }) => {
      const user = sessions.touch();
      return { user: user ? publicUser(user) : null };
    },
  });
}

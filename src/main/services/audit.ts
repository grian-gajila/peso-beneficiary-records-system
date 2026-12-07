import { count, desc, eq, sql } from 'drizzle-orm';
import { getDatabase } from '../database/client';
import { auditLogs, users } from '../database/schema';
import { AppError, type createHandlerFactory } from '../ipc/define-handler';

type DefineHandler = ReturnType<typeof createHandlerFactory>;

export function registerAuditHandlers(defineHandler: DefineHandler): void {
  defineHandler('audit:report', {
    run: async ({ action, program, recordCount }, { user }) => {
      if (!user)
        throw new AppError(
          'UNAUTHENTICATED',
          'Please sign in before exporting or printing.',
        );
      await getDatabase()
        .insert(auditLogs)
        .values({
          userId: user.userId,
          action: `records:${action}`,
          entityType: 'record_report',
          result: 'success',
          details: {
            channel: 'audit:report',
            actorName: user.fullName,
            actorUsername: user.username,
            program,
            recordCount,
          },
        });
      return { logged: true };
    },
  });

  defineHandler('audit:list', {
    adminOnly: true,
    run: async ({ page, pageSize }) => {
      const db = getDatabase();
      const offset = (page - 1) * pageSize;
      const [items, totals] = await Promise.all([
        db
          .select({
            id: auditLogs.id,
            actor: sql<string | null>`COALESCE(
            ${auditLogs.details}->>'actorName',
            ${users.fullName},
            CASE
              WHEN ${auditLogs.action} = 'auth:login'
              THEN ${auditLogs.details}->>'username'
            END
          )`,
            actorUsername: sql<string | null>`COALESCE(
            ${auditLogs.details}->>'actorUsername',
            ${users.username},
            CASE
              WHEN ${auditLogs.action} = 'auth:login'
              THEN ${auditLogs.details}->>'username'
            END
          )`,
            action: auditLogs.action,
            entityType: auditLogs.entityType,
            entityId: auditLogs.entityId,
            result: auditLogs.result,
            details: auditLogs.details,
            occurredAt: auditLogs.occurredAt,
          })
          .from(auditLogs)
          .leftJoin(users, eq(auditLogs.userId, users.id))
          .orderBy(desc(auditLogs.occurredAt), desc(auditLogs.id))
          .limit(pageSize)
          .offset(offset),
        db.select({ total: count() }).from(auditLogs),
      ]);
      return {
        items,
        total: totals[0]?.total ?? 0,
        page,
        pageSize,
      };
    },
  });
}

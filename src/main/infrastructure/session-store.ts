import { randomBytes } from 'node:crypto';

export type UserRole = 'admin' | 'staff';

export interface SessionUser {
  userId: string;
  username: string;
  fullName: string;
  role: UserRole;
  securityVersion: number;
}

interface Entry {
  token: string;
  user: SessionUser;
  lastActivity: number;
}

/**
 * In-memory session held only in the main process. The renderer never receives
 * credentials; one window = one session.
 */
export class SessionStore {
  private entry: Entry | null = null;

  constructor(private readonly idleTimeoutMs: number) {}

  create(user: SessionUser): string {
    const token = randomBytes(32).toString('hex');
    this.entry = { token, user, lastActivity: Date.now() };
    return token;
  }

  /** Returns the user and refreshes activity, or null if absent/expired. */
  touch(): SessionUser | null {
    if (!this.entry) return null;
    if (Date.now() - this.entry.lastActivity > this.idleTimeoutMs) {
      this.entry = null;
      return null;
    }
    this.entry.lastActivity = Date.now();
    return this.entry.user;
  }

  updateUser(user: SessionUser): void {
    if (this.entry?.user.userId === user.userId) {
      this.entry.user = user;
    }
  }

  destroy(): void {
    this.entry = null;
  }
}

import { app, BrowserWindow, session } from 'electron';
import { eq } from 'drizzle-orm';
import { join } from 'node:path';
import { stopLocalPostgres } from './database/local-postgres';
import { isPackagedApp } from './runtime';
import { getDatabase, pool } from './database/client';
import { auditLogs, users } from './database/schema';
import { SessionStore } from './infrastructure/session-store';
import { createHandlerFactory } from './ipc/define-handler';
import { registerAuthHandlers } from './services/auth';
import { registerAuditHandlers } from './services/audit';
import { registerImportHandlers } from './services/imports';
import { registerRecordHandlers } from './services/records';
import { registerReportHandlers } from './services/reports';
import { registerUserHandlers } from './services/users';

const IDLE_TIMEOUT_MS = 15 * 60 * 1000;
const isDev = !isPackagedApp;
const DEV_URL = MAIN_WINDOW_VITE_DEV_SERVER_URL;

let mainWindow: BrowserWindow | null = null;

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 640,
    title: 'PESO Beneficiary Records',
    show: false,
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
    },
  });

  mainWindow.once('ready-to-show', () => mainWindow?.show());
  mainWindow.setMenu(null);

  // Never open arbitrary windows or navigate away from the app.
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-navigate', (e, url) => {
    if (!(DEV_URL && url.startsWith(DEV_URL))) e.preventDefault();
  });

  if (isDev && DEV_URL) {
    void mainWindow.loadURL(DEV_URL);
  } else {
    const rendererPath = join(
      __dirname,
      `../renderer/${MAIN_WINDOW_VITE_NAME}/index.html`,
    );
    void mainWindow.loadFile(rendererPath).catch((error: unknown) => {
      console.error(`[renderer:load] ${rendererPath}`, error);
    });
  }
}

function applyCsp(): void {
  const csp = isDev
    ? "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; connect-src 'self' ws:; img-src 'self' data:; object-src 'none'; base-uri 'none'"
    : "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'";
  session.defaultSession.webRequest.onHeadersReceived((details, cb) => {
    cb({
      responseHeaders: {
        ...details.responseHeaders,
        'Content-Security-Policy': [csp],
      },
    });
  });
}

// Single instance: two app copies must not run migrations or backups at once.
if (!app.requestSingleInstanceLock()) app.quit();

app.whenReady().then(() => {
  applyCsp();

  const sessions = new SessionStore(IDLE_TIMEOUT_MS);
  const defineHandler = createHandlerFactory({
    sessions,
    validateSession: async (sessionUser) => {
      const [currentUser] = await getDatabase()
        .select({
          userId: users.id,
          username: users.username,
          fullName: users.fullName,
          role: users.role,
          isActive: users.isActive,
          securityVersion: users.securityVersion,
        })
        .from(users)
        .where(eq(users.id, sessionUser.userId))
        .limit(1);
      if (
        !currentUser ||
        !currentUser.isActive ||
        currentUser.role !== sessionUser.role ||
        currentUser.securityVersion !== sessionUser.securityVersion ||
        (currentUser.role !== 'admin' && currentUser.role !== 'staff')
      ) {
        return null;
      }
      return {
        userId: currentUser.userId,
        username: currentUser.username,
        fullName: currentUser.fullName,
        role: currentUser.role,
        securityVersion: currentUser.securityVersion,
      };
    },
    audit: async (entry) => {
      await getDatabase()
        .insert(auditLogs)
        .values({
          userId: entry.userId,
          action: entry.action,
          entityType: entry.entityType,
          entityId: entry.entityId,
          result: entry.result,
          details: {
            channel: entry.channel,
            actorName: entry.actorName,
            actorUsername: entry.actorUsername,
            ...entry.details,
          },
        });
    },
    isTrustedSender: (e) =>
      mainWindow !== null && e.sender === mainWindow.webContents,
  });

  registerAuthHandlers(defineHandler);
  registerAuditHandlers(defineHandler);
  registerRecordHandlers(defineHandler);
  registerReportHandlers(defineHandler);
  registerImportHandlers(defineHandler);
  registerUserHandlers(defineHandler);

  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });

  let shutdownInProgress = false;
  app.on('before-quit', (event) => {
    if (shutdownInProgress) return;
    shutdownInProgress = true;
    event.preventDefault();
    void (async () => {
      await pool?.end();
      if (isPackagedApp) await stopLocalPostgres();
      app.exit(0);
    })().catch((error: unknown) => {
      console.error('[database:shutdown]', error);
      app.exit(1);
    });
  });
});

app.on('second-instance', () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  }
});

app.on('web-contents-created', (_e, contents) => {
  contents.on('will-attach-webview', (e) => e.preventDefault());
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

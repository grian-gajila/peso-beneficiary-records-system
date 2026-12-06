import { Fragment, StrictMode, useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { z } from 'zod';
import {
  AlertCircle,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  CircleHelp,
  Database,
  Download,
  Eye,
  EyeOff,
  FileClock,
  FileSpreadsheet,
  LayoutDashboard,
  LogOut,
  Printer,
  RefreshCw,
  Search,
  Settings,
  ShieldCheck,
  Upload,
  UserCog,
  UsersRound,
  X,
} from 'lucide-react';
import type {
  IpcChannel,
  IpcResult,
  Program,
  ProgramFilter,
} from './shared/contracts/ipc';
import { ipcContracts } from './shared/contracts/ipc';
import logo from './assets/peso-logo.png';
import './index.css';

const loginFormSchema = ipcContracts['auth:login'].input;
const initialAdminFormSchema = ipcContracts['auth:setup-admin'].input
  .extend({ confirmPassword: z.string() })
  .refine((value) => value.password === value.confirmPassword, {
    message: 'Passwords do not match.',
    path: ['confirmPassword'],
  });
const createUserFormSchema = ipcContracts['users:create'].input
  .extend({ confirmPassword: z.string() })
  .refine((value) => value.password === value.confirmPassword, {
    message: 'Passwords do not match.',
    path: ['confirmPassword'],
  });
const updateUserFormSchema = ipcContracts['users:update'].input;
const resetPasswordFormSchema = ipcContracts['users:reset-password'].input
  .extend({ confirmPassword: z.string() })
  .refine((value) => value.password === value.confirmPassword, {
    message: 'Passwords do not match.',
    path: ['confirmPassword'],
  });

type User = {
  userId: string;
  username: string;
  fullName: string;
  role: 'admin' | 'staff';
};

type ManagedUser = {
  id: string;
  username: string;
  fullName: string;
  role: 'admin' | 'staff';
  isActive: boolean;
  createdAt: string | Date;
  updatedAt: string | Date;
};

type SystemStatus = {
  connected: boolean;
  schemaReady: boolean;
  message: string;
};

type RecordSummary = {
  id: string;
  program: string;
  name: string;
  birthdate: string | null;
  cityMunicipality: string | null;
  barangay: string | null;
  contactNumber: string | null;
  streetPurok: string | null;
  recordDate: string | null;
  createdAt: string | Date;
};

type RecordDetails = RecordSummary & {
  sex: string | null;
  civilStatus: string | null;
  region: string | null;
  province: string | null;
  district: string | null;
  raw: Record<string, unknown>;
};

type DashboardSummary = {
  totalRecords: number;
  aicsRecords: number;
  tupadRecords: number;
  importBatches: number;
  recentImports: Array<{
    id: string;
    program: string;
    fileName: string | null;
    status: string;
    createdAt: string | Date;
  }>;
};

type ImportBatch = {
  id: string;
  program: string;
  sourceType: string;
  fileName: string | null;
  status: string;
  totals: unknown;
  createdAt: string | Date;
  committedAt: string | Date | null;
  importedBy: string | null;
};

type WorkbookSelection =
  | { cancelled: true }
  | {
      cancelled: false;
      batchId: string;
      program: Program;
      fileName: string;
      sheets: Array<{ name: string; rows: number }>;
    };

type ImportPreview = {
  batchId: string;
  program: Program;
  fileName: string;
  sheetName: string;
  rowCount: number;
  rows: Array<{
    sourceRowNumber: number;
    name: string;
    birthdate: string | null;
    barangay: string | null;
  }>;
  hasMore: boolean;
};

type ImportResult = {
  batchId: string;
  imported: number;
};

type Page =
  | 'dashboard'
  | 'search'
  | 'aics'
  | 'tupad'
  | 'import'
  | 'history'
  | 'users'
  | 'settings'
  | 'help';
type AuthView = 'loading' | 'setup' | 'login' | 'app' | 'database' | 'bridge';

async function request<T>(channel: IpcChannel, input?: unknown): Promise<T> {
  const result: IpcResult<T> = await window.bms.invoke<T>(channel, input);
  if (!result.ok) throw new Error(result.error.message);
  return result.data;
}

function formatDate(value: string | Date | null | undefined): string {
  if (!value) return '—';
  const date =
    typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
      ? new Date(`${value}T12:00:00`)
      : new Date(value);
  return Number.isNaN(date.getTime())
    ? String(value)
    : new Intl.DateTimeFormat('en-PH', { dateStyle: 'medium' }).format(date);
}

function readableLabel(value: string | null | undefined): string {
  if (!value) return '—';
  return value
    .split(/[_\s]+/)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1).toLowerCase())
    .join(' ');
}

function zodErrorMessage(error: z.ZodError): string {
  return error.issues
    .map((issue) => {
      const path = issue.path.map(String).join('.');
      return path ? `${path}: ${issue.message}` : issue.message;
    })
    .join('; ');
}

function App() {
  const [authView, setAuthView] = useState<AuthView>('loading');
  const [user, setUser] = useState<User | null>(null);
  const [systemStatus, setSystemStatus] = useState<SystemStatus | null>(null);
  const [page, setPage] = useState<Page>('dashboard');
  const [error, setError] = useState('');

  const checkConnection = useCallback(async () => {
    if (typeof window.bms?.invoke !== 'function') {
      setError(
        'The secure application bridge did not load. Restart the app after updating it; if the issue continues, rebuild or reinstall the application.',
      );
      setSystemStatus(null);
      setAuthView('bridge');
      return;
    }

    try {
      const status = await request<SystemStatus>('system:status');
      setSystemStatus(status);
      if (!status.connected || !status.schemaReady) {
        setAuthView('database');
        return;
      }

      const setup = await request<{ needsSetup: boolean }>('auth:setup-status');
      if (setup.needsSetup) {
        setAuthView('setup');
        return;
      }

      const sessionResult = await request<{ user: User | null }>(
        'auth:session',
      );
      if (sessionResult.user) {
        setUser(sessionResult.user);
        setAuthView('app');
      } else {
        setAuthView('login');
      }
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : 'Unable to check the database.',
      );
      setAuthView('database');
    }
  }, []);

  useEffect(() => {
    void checkConnection();
  }, [checkConnection]);

  const signIn = async (username: string, password: string) => {
    setError('');
    const signedIn = await request<User>('auth:login', { username, password });
    setUser(signedIn);
    setPage('dashboard');
    setAuthView('app');
  };

  const createInitialAdmin = async (input: {
    fullName: string;
    username: string;
    password: string;
  }) => {
    setError('');
    const created = await request<User>('auth:setup-admin', input);
    setUser(created);
    setPage('dashboard');
    setAuthView('app');
  };

  const signOut = async () => {
    try {
      await request<{ loggedOut: boolean }>('auth:logout');
      setUser(null);
      setAuthView('login');
      setPage('dashboard');
    } catch (reason) {
      setError(
        reason instanceof Error ? reason.message : 'Unable to sign out.',
      );
    }
  };

  if (authView === 'loading') {
    return (
      <AuthShell>
        <p className="loading-copy">Checking your local database…</p>
      </AuthShell>
    );
  }

  if (authView === 'database') {
    return (
      <AuthShell>
        <div className="auth-icon warning-icon">
          <Database size={22} />
        </div>
        <p className="eyebrow">Database setup</p>
        <h1>Can’t reach your records yet</h1>
        <p className="auth-description">
          {systemStatus?.message ??
            error ??
            'The database could not be checked.'}
        </p>
        {systemStatus?.connected && !systemStatus.schemaReady && (
          <div className="setup-instructions">
            <strong>Apply the database schema</strong>
            <code>npm run db:generate</code>
            <code>npm run db:migrate</code>
          </div>
        )}
        {!systemStatus?.connected && (
          <p className="muted-copy">
            Confirm PostgreSQL is running and BMS_DATABASE_URL in your local
            .env file points to the correct database.
          </p>
        )}
        <button
          className="primary-button full-button"
          type="button"
          onClick={() => void checkConnection()}
        >
          <RefreshCw size={16} /> Check connection again
        </button>
      </AuthShell>
    );
  }

  if (authView === 'bridge') {
    return (
      <AuthShell>
        <div className="auth-icon warning-icon">
          <AlertCircle size={22} />
        </div>
        <p className="eyebrow">Application startup</p>
        <h1>Secure app connection unavailable</h1>
        <p className="auth-description">{error}</p>
      </AuthShell>
    );
  }

  if (authView === 'login') {
    return (
      <AuthShell variant="login">
        <div className="login-heading">
          <p className="login-access-label">
            <ShieldCheck size={14} />
            Authorized access
          </p>
          <h1>Sign in to your account</h1>
          <p className="auth-description">
            Access local beneficiary records using your PESO account.
          </p>
        </div>
        <LoginForm onSubmit={signIn} />
        {error && <ErrorNotice message={error} />}
      </AuthShell>
    );
  }

  if (authView === 'setup') {
    return (
      <AuthShell variant="login">
        <div className="login-heading">
          <p className="login-access-label">
            <ShieldCheck size={14} />
            First-time setup
          </p>
          <h1>Create the first administrator</h1>
          <p className="auth-description">
            This local database is empty. Set up an administrator account to
            begin; this screen is disabled once an account exists.
          </p>
        </div>
        <InitialAdminForm onSubmit={createInitialAdmin} />
        {error && <ErrorNotice message={error} />}
      </AuthShell>
    );
  }

  const navigate = (nextPage: Page) => {
    setError('');
    setPage(nextPage);
  };

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand">
          <img src={logo} alt="PESO logo" />
          <div>
            <strong>PESO Records</strong>
            <span>Beneficiary management</span>
          </div>
        </div>
        <p className="nav-caption">WORKSPACE</p>
        <nav className="main-nav" aria-label="Main navigation">
          <NavButton
            active={page === 'dashboard'}
            icon={<LayoutDashboard />}
            onClick={() => navigate('dashboard')}
          >
            Dashboard
          </NavButton>
          <NavButton
            active={page === 'search'}
            icon={<Search />}
            onClick={() => navigate('search')}
          >
            Search records
          </NavButton>
          <NavButton
            active={page === 'aics'}
            icon={<UsersRound />}
            onClick={() => navigate('aics')}
          >
            AICS records
          </NavButton>
          <NavButton
            active={page === 'tupad'}
            icon={<UsersRound />}
            onClick={() => navigate('tupad')}
          >
            TUPAD records
          </NavButton>
          {user?.role === 'admin' && (
            <>
              <NavButton
                active={page === 'import'}
                icon={<FileSpreadsheet />}
                onClick={() => navigate('import')}
              >
                Import data
              </NavButton>
              <NavButton
                active={page === 'history'}
                icon={<FileClock />}
                onClick={() => navigate('history')}
              >
                Import history
              </NavButton>
              <NavButton
                active={page === 'users'}
                icon={<UserCog />}
                onClick={() => navigate('users')}
              >
                Manage users
              </NavButton>
            </>
          )}
        </nav>

        <div className="sidebar-bottom">
          <NavButton
            active={page === 'settings'}
            icon={<Settings />}
            onClick={() => navigate('settings')}
          >
            Settings
          </NavButton>
          <NavButton
            active={page === 'help'}
            icon={<CircleHelp />}
            onClick={() => navigate('help')}
          >
            Help
          </NavButton>
          <div className="account">
            <div className="account-avatar">
              {user?.fullName
                .split(/\s+/)
                .map((part) => part[0])
                .slice(0, 2)
                .join('')}
            </div>
            <div className="account-copy">
              <strong>{user?.fullName}</strong>
              <span>{user?.role === 'admin' ? 'Administrator' : 'Staff'}</span>
            </div>
            <button
              type="button"
              className="logout-button"
              onClick={() => void signOut()}
              aria-label="Sign out"
              title="Sign out"
            >
              <LogOut size={16} />
            </button>
          </div>
        </div>
      </aside>

      <main className="workspace">
        <header className="topbar">
          <div>
            <p className="eyebrow">PESO · LOCAL RECORDS</p>
            <h1>{pageTitle(page)}</h1>
          </div>
          <div
            className={`connection-pill ${systemStatus?.connected ? 'connected' : 'disconnected'}`}
          >
            <span className="connection-dot" />
            {systemStatus?.connected
              ? 'Database connected'
              : 'Database offline'}
          </div>
        </header>

        <section className="content">
          {error && (
            <ErrorNotice message={error} onDismiss={() => setError('')} />
          )}
          {page === 'dashboard' && <DashboardPage navigate={navigate} />}
          {(page === 'search' || page === 'aics' || page === 'tupad') && (
            <SearchPage
              key={page}
              initialProgram={
                page === 'aics' ? 'AICS' : page === 'tupad' ? 'TUPAD' : 'ALL'
              }
              onError={setError}
            />
          )}
          {page === 'import' && <ImportWizard />}
          {page === 'history' && user?.role === 'admin' && (
            <ImportHistoryPage onError={setError} />
          )}
          {page === 'users' && user?.role === 'admin' && (
            <UserManagementPage
              currentUser={user}
              onCurrentUserUpdate={setUser}
            />
          )}
          {page === 'settings' && (
            <SettingsPage
              status={systemStatus}
              user={user}
              onRefresh={checkConnection}
            />
          )}
          {page === 'help' && <HelpPage />}
        </section>
      </main>
    </div>
  );
}

function AuthShell({
  children,
  variant = 'default',
}: {
  children: React.ReactNode;
  variant?: 'default' | 'login';
}) {
  const isLogin = variant === 'login';
  return (
    <main className={`auth-shell${isLogin ? ' login-shell' : ''}`}>
      <section className={`auth-card${isLogin ? ' login-card' : ''}`}>
        {isLogin ? (
          <div className="login-brand">
            <img className="auth-logo" src={logo} alt="PESO logo" />
            <div className="login-brand-copy">
              <span>Public Employment Service Office</span>
              <strong>Beneficiary Records System</strong>
            </div>
          </div>
        ) : (
          <img className="auth-logo" src={logo} alt="PESO logo" />
        )}
        {children}
      </section>
      <p className="auth-footer">
        {isLogin
          ? 'Local database · Authorized personnel only'
          : 'PESO Beneficiary Records · Local database'}
      </p>
    </main>
  );
}

function LoginForm({
  onSubmit,
}: {
  onSubmit: (username: string, password: string) => Promise<void>;
}) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState('');

  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setFormError('');
    const parsed = loginFormSchema.safeParse({ username, password });
    if (!parsed.success) {
      setFormError(zodErrorMessage(parsed.error));
      return;
    }

    setBusy(true);
    try {
      await onSubmit(parsed.data.username, parsed.data.password);
    } catch (reason) {
      setFormError(
        reason instanceof Error ? reason.message : 'Unable to sign in.',
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="auth-form" noValidate onSubmit={submit}>
      <label>
        Username
        <input
          autoComplete="username"
          value={username}
          onChange={(event) => setUsername(event.target.value)}
        />
      </label>
      <label>
        Password
        <PasswordInput
          autoComplete="current-password"
          value={password}
          onChange={setPassword}
        />
      </label>
      {formError && <ErrorNotice message={formError} />}
      <button
        className="primary-button full-button"
        type="submit"
        disabled={busy}
      >
        {busy ? 'Signing in…' : 'Sign in'}
      </button>
    </form>
  );
}

function InitialAdminForm({
  onSubmit,
}: {
  onSubmit: (input: {
    fullName: string;
    username: string;
    password: string;
  }) => Promise<void>;
}) {
  const [fullName, setFullName] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState('');

  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setFormError('');
    const parsed = initialAdminFormSchema.safeParse({
      fullName,
      username,
      password,
      confirmPassword,
    });
    if (!parsed.success) {
      setFormError(zodErrorMessage(parsed.error));
      return;
    }

    setBusy(true);
    try {
      await onSubmit({
        fullName: parsed.data.fullName,
        username: parsed.data.username,
        password: parsed.data.password,
      });
    } catch (reason) {
      setFormError(
        reason instanceof Error
          ? reason.message
          : 'Unable to create the administrator account.',
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="auth-form" noValidate onSubmit={submit}>
      <label>
        Full name
        <input
          autoComplete="name"
          value={fullName}
          onChange={(event) => setFullName(event.target.value)}
        />
      </label>
      <label>
        Username
        <input
          autoComplete="username"
          value={username}
          onChange={(event) => setUsername(event.target.value)}
        />
      </label>
      <label>
        Password
        <PasswordInput
          autoComplete="new-password"
          value={password}
          onChange={setPassword}
        />
      </label>
      <label>
        Confirm password
        <PasswordInput
          autoComplete="new-password"
          value={confirmPassword}
          onChange={setConfirmPassword}
        />
      </label>
      <p className="muted-copy">
        Use at least 12 characters. The password is stored as a secure hash.
      </p>
      {formError && <ErrorNotice message={formError} />}
      <button
        className="primary-button full-button"
        type="submit"
        disabled={busy}
      >
        {busy ? 'Creating account…' : 'Create administrator'}
      </button>
    </form>
  );
}

function PasswordInput({
  autoComplete,
  onChange,
  value,
}: {
  autoComplete: 'current-password' | 'new-password';
  onChange: (value: string) => void;
  value: string;
}) {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    if (!value) setVisible(false);
  }, [value]);

  return (
    <span className="password-input-wrap">
      <input
        autoComplete={autoComplete}
        type={visible ? 'text' : 'password'}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
      <button
        aria-label={visible ? 'Hide password' : 'Show password'}
        aria-pressed={visible}
        className="password-visibility-toggle"
        onClick={() => setVisible((current) => !current)}
        type="button"
      >
        {visible ? (
          <EyeOff aria-hidden="true" size={16} />
        ) : (
          <Eye aria-hidden="true" size={16} />
        )}
      </button>
    </span>
  );
}

function NavButton({
  active,
  icon,
  onClick,
  children,
}: {
  active: boolean;
  icon: React.ReactNode;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      className={`nav-item ${active ? 'active' : ''}`}
      type="button"
      onClick={onClick}
    >
      {icon}
      <span>{children}</span>
    </button>
  );
}

function pageTitle(page: Page): string {
  return {
    dashboard: 'Dashboard',
    search: 'Search records',
    aics: 'AICS records',
    tupad: 'TUPAD records',
    import: 'Import data',
    history: 'Import history',
    users: 'Manage users',
    settings: 'Settings',
    help: 'Help & support',
  }[page];
}

function DashboardPage({ navigate }: { navigate: (page: Page) => void }) {
  const [summary, setSummary] = useState<DashboardSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const refresh = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      setSummary(await request<DashboardSummary>('dashboard:summary'));
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : 'Unable to load dashboard data.',
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  return (
    <div className="page-stack">
      <div className="page-intro">
        <div>
          <p className="eyebrow">OVERVIEW</p>
          <h2>Records at a glance</h2>
          <p>
            Counts below come directly from your connected PostgreSQL database.
          </p>
        </div>
        <button
          className="secondary-button"
          type="button"
          onClick={() => void refresh()}
          disabled={loading}
        >
          <RefreshCw size={16} /> Refresh
        </button>
      </div>
      {error && <ErrorNotice message={error} />}
      <div className="stat-grid">
        <StatCard
          label="Total records"
          value={summary?.totalRecords}
          loading={loading}
          icon={<Database />}
        />
        <StatCard
          label="AICS records"
          value={summary?.aicsRecords}
          loading={loading}
          icon={<UsersRound />}
        />
        <StatCard
          label="TUPAD records"
          value={summary?.tupadRecords}
          loading={loading}
          icon={<UsersRound />}
        />
        <StatCard
          label="Import batches"
          value={summary?.importBatches}
          loading={loading}
          icon={<FileClock />}
        />
      </div>
      <div className="dashboard-columns">
        <section className="surface-card recent-card">
          <div className="section-heading">
            <div>
              <h3>Recent imports</h3>
              <p>Latest import activity recorded in this database.</p>
            </div>
            <button
              className="text-button"
              type="button"
              onClick={() => navigate('history')}
            >
              Import history <ChevronRight size={15} />
            </button>
          </div>
          {!summary?.recentImports.length && !loading ? (
            <EmptyState
              title="No imports yet"
              description="Your import batches will appear here after data is loaded."
            />
          ) : (
            <div className="recent-list">
              {summary?.recentImports.map((batch) => (
                <div className="recent-row" key={batch.id}>
                  <div className="recent-icon">
                    <FileSpreadsheet size={17} />
                  </div>
                  <div className="recent-copy">
                    <strong>
                      {batch.fileName || `${batch.program} import`}
                    </strong>
                    <span>
                      {batch.program} · {formatDate(batch.createdAt)}
                    </span>
                  </div>
                  <span
                    className={`batch-status ${batch.status.toLowerCase()}`}
                  >
                    {readableLabel(batch.status)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </section>
        <section className="surface-card quick-card">
          <p className="eyebrow">QUICK ACTION</p>
          <h3>Find a beneficiary record</h3>
          <p>
            Search all imported AICS and TUPAD records by name, contact,
            location, occupation, record ID, or other imported details.
          </p>
          <button
            className="primary-button"
            type="button"
            onClick={() => navigate('search')}
          >
            <Search size={16} /> Search records
          </button>
        </section>
      </div>
    </div>
  );
}

function StatCard({
  label,
  value,
  loading,
  icon,
}: {
  label: string;
  value: number | undefined;
  loading: boolean;
  icon: React.ReactNode;
}) {
  return (
    <article className="stat-card">
      <div className="stat-icon">{icon}</div>
      <span>{label}</span>
      <strong>{loading ? '…' : (value ?? 0).toLocaleString('en-PH')}</strong>
      <small>From connected database</small>
    </article>
  );
}

function SearchPage({
  initialProgram,
  onError,
}: {
  initialProgram: ProgramFilter;
  onError: (message: string) => void;
}) {
  const [query, setQuery] = useState('');
  const [submittedSearch, setSubmittedSearch] = useState<{
    query: string;
    program: ProgramFilter;
  } | null>({ query: '', program: initialProgram });
  const program = initialProgram;
  const [page, setPage] = useState(1);
  const [rows, setRows] = useState<RecordSummary[]>([]);
  const [total, setTotal] = useState(0);
  const [selectedId, setSelectedId] = useState('');
  const [details, setDetails] = useState<RecordDetails | null>(null);
  const [loading, setLoading] = useState(true);
  const [printDialogOpen, setPrintDialogOpen] = useState(false);
  const pageSize = 25;

  useEffect(() => {
    if (!submittedSearch) {
      setLoading(false);
      return;
    }

    let active = true;
    setLoading(true);
    void request<{
      items: RecordSummary[];
      total: number;
      page: number;
      pageSize: number;
    }>('records:search', {
      query: submittedSearch.query,
      program: submittedSearch.program,
      page,
      pageSize,
    })
      .then((result) => {
        if (!active) return;
        onError('');
        setRows(result.items);
        setTotal(result.total);
        setSelectedId((current) =>
          current && result.items.some((record) => record.id === current)
            ? current
            : (result.items[0]?.id ?? ''),
        );
      })
      .catch((reason: unknown) => {
        if (active)
          onError(reason instanceof Error ? reason.message : 'Search failed.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [submittedSearch, page, pageSize, onError]);

  const submitSearch = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    onError('');
    setPage(1);
    setRows([]);
    setTotal(0);
    setSelectedId('');
    setDetails(null);
    setSubmittedSearch({ query: query.trim(), program });
  };

  useEffect(() => {
    if (!selectedId) {
      setDetails(null);
      return;
    }
    let active = true;
    void request<RecordDetails | null>('records:get', { id: selectedId })
      .then((record) => {
        if (active) setDetails(record);
      })
      .catch((reason: unknown) => {
        if (active)
          onError(
            reason instanceof Error
              ? reason.message
              : 'Unable to load record details.',
          );
      });
    return () => {
      active = false;
    };
  }, [selectedId, onError]);

  const exportPage = () => {
    if (!rows.length) return;
    const escape = (value: string) => {
      const safeValue = /^[\t\r ]*[=+\-@]/.test(value) ? `'${value}` : value;
      return `"${safeValue.replaceAll('"', '""')}"`;
    };
    const data = [
      [
        'Name',
        'Program',
        'Birth date',
        'Municipality',
        'Barangay',
        'Record date',
      ],
      ...rows.map((record) => [
        record.name,
        record.program,
        record.birthdate ?? '',
        record.cityMunicipality ?? '',
        record.barangay ?? '',
        record.recordDate ?? '',
      ]),
    ]
      .map((row) => row.map(escape).join(','))
      .join('\r\n');
    const link = document.createElement('a');
    const url = URL.createObjectURL(
      new Blob([data], { type: 'text/csv;charset=utf-8' }),
    );
    link.href = url;
    link.download = `peso-records-page-${page}.csv`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const start = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const end = Math.min(page * pageSize, total);
  const pageCount = Math.max(1, Math.ceil(total / pageSize));

  return (
    <div className="page-stack">
      <div className="page-intro">
        <div>
          <p className="eyebrow">BENEFICIARY RECORDS</p>
          <h2>
            {program === 'ALL'
              ? 'Search all records'
              : `Search ${program} records`}
          </h2>
          <p>
            {program === 'ALL'
              ? 'Results from AICS and TUPAD appear together. '
              : `Showing ${program} records. `}
            Search by name, contact, location, occupation, record ID, or other
            imported details.
          </p>
        </div>
        <div className="page-actions">
          <button
            className="secondary-button"
            type="button"
            onClick={() => setPrintDialogOpen(true)}
            disabled={!total || loading}
          >
            <Printer size={16} /> Print pages
          </button>
          <button
            className="secondary-button"
            type="button"
            onClick={exportPage}
            disabled={!rows.length}
          >
            <Download size={16} /> Export current page
          </button>
        </div>
      </div>
      <form className="surface-card search-card" onSubmit={submitSearch}>
        <label className="search-field">
          <Search size={18} />
          <input
            autoComplete="off"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search any recorded detail, including name or record ID"
            aria-label="Search records"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              aria-label="Clear search"
            >
              <X size={16} />
            </button>
          )}
        </label>
        <button className="primary-button" type="submit" disabled={loading}>
          <Search size={16} />
          Search
        </button>
      </form>

      <div className="results-layout">
        <section className="surface-card table-card">
          <div className="table-heading">
            <div>
              <h3>Matching records</h3>
              <p>
                {loading
                  ? 'Searching database…'
                  : submittedSearch
                    ? `${total.toLocaleString('en-PH')} records found`
                    : 'Enter a search term and click Search.'}
              </p>
            </div>
          </div>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Beneficiary</th>
                  <th>Program</th>
                  <th>Barangay</th>
                  <th>Record date</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((record) => (
                  <tr
                    key={record.id}
                    className={selectedId === record.id ? 'selected' : ''}
                    onClick={() => setSelectedId(record.id)}
                  >
                    <td>
                      <strong>{record.name}</strong>
                      <span className="table-subtext">
                        {record.id.slice(0, 8).toUpperCase()}
                      </span>
                    </td>
                    <td>
                      <span
                        className={`program-tag ${record.program.toLowerCase()}`}
                      >
                        {record.program}
                      </span>
                    </td>
                    <td>{record.barangay || '—'}</td>
                    <td>{formatDate(record.recordDate)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!loading && rows.length === 0 && (
              <EmptyState
                title={
                  !submittedSearch
                    ? 'Ready to search'
                    : submittedSearch.query
                      ? 'No matching records'
                      : 'No records in this database'
                }
                description={
                  !submittedSearch
                    ? 'Enter a name or other detail above, then press Search.'
                    : submittedSearch.query
                      ? 'Try another name or recorded detail.'
                      : 'Import data to make records searchable.'
                }
              />
            )}
          </div>
          <div className="pagination">
            <span>
              Showing {start}–{end} of {total.toLocaleString('en-PH')}
            </span>
            <div>
              <button
                type="button"
                aria-label="Previous page"
                disabled={!submittedSearch || page <= 1}
                onClick={() => setPage((value) => Math.max(1, value - 1))}
              >
                <ChevronLeft size={16} />
              </button>
              <span className="page-count">
                Page {page} of {pageCount}
              </span>
              <button
                type="button"
                aria-label="Next page"
                disabled={!submittedSearch || page >= pageCount}
                onClick={() =>
                  setPage((value) => Math.min(pageCount, value + 1))
                }
              >
                <ChevronRight size={16} />
              </button>
            </div>
          </div>
        </section>
        <RecordDetailsPanel record={details} />
      </div>
      {printDialogOpen && (
        <PrintRecordsDialog
          currentPage={page}
          pageCount={pageCount}
          pageSize={pageSize}
          program={submittedSearch?.program ?? program}
          query={submittedSearch?.query ?? ''}
          total={total}
          onClose={() => setPrintDialogOpen(false)}
        />
      )}
    </div>
  );
}

function PrintRecordsDialog({
  currentPage,
  pageCount,
  pageSize,
  program,
  query,
  total,
  onClose,
}: {
  currentPage: number;
  pageCount: number;
  pageSize: number;
  program: ProgramFilter;
  query: string;
  total: number;
  onClose: () => void;
}) {
  const [fromPage, setFromPage] = useState(String(currentPage));
  const [toPage, setToPage] = useState(String(currentPage));
  const [previewPages, setPreviewPages] = useState<Array<{
    page: number;
    items: RecordSummary[];
  }> | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const pageRangeSchema = z
    .object({
      fromPage: z.number().int().min(1).max(pageCount),
      toPage: z.number().int().min(1).max(pageCount),
    })
    .refine((range) => range.fromPage <= range.toPage, {
      message: 'End page must be the same as or greater than start page.',
      path: ['toPage'],
    });

  const createPreview = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError('');
    const parsed = pageRangeSchema.safeParse({
      fromPage: Number(fromPage),
      toPage: Number(toPage),
    });
    if (!parsed.success) {
      setError(zodErrorMessage(parsed.error));
      return;
    }

    setLoading(true);
    try {
      const loadedPages: Array<{ page: number; items: RecordSummary[] }> = [];
      for (
        let requestedPage = parsed.data.fromPage;
        requestedPage <= parsed.data.toPage;
        requestedPage += 1
      ) {
        const result = await request<{
          items: RecordSummary[];
          total: number;
        }>('records:search', {
          query,
          program,
          page: requestedPage,
          pageSize,
        });
        loadedPages.push({ page: requestedPage, items: result.items });
      }
      setPreviewPages(loadedPages);
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : 'Unable to prepare the print preview.',
      );
    } finally {
      setLoading(false);
    }
  };

  return createPortal(
    <div className="print-dialog-backdrop">
      <section
        aria-labelledby="print-dialog-title"
        aria-modal="true"
        className="print-dialog"
        role="dialog"
      >
        <div className="print-dialog-header">
          <div>
            <p className="eyebrow">PRINT RECORDS</p>
            <h2 id="print-dialog-title">
              {previewPages ? 'Print preview' : 'Choose pages to print'}
            </h2>
          </div>
          <button
            aria-label="Close print dialog"
            className="icon-button"
            onClick={onClose}
            type="button"
          >
            <X size={18} />
          </button>
        </div>
        {previewPages ? (
          <>
            <div className="print-preview-toolbar">
              <span>
                Previewing results pages {previewPages[0]?.page}–{' '}
                {previewPages[previewPages.length - 1]?.page}
              </span>
              <div>
                <button
                  className="secondary-button"
                  onClick={() => setPreviewPages(null)}
                  type="button"
                >
                  Change pages
                </button>
                <button
                  className="primary-button"
                  onClick={() => window.print()}
                  type="button"
                >
                  <Printer size={15} /> Print
                </button>
              </div>
            </div>
            <div className="print-preview-scroll">
              <div className="print-report">
                {previewPages.map(({ page: reportPage, items }) => (
                  <article className="print-sheet" key={reportPage}>
                    <header className="print-report-header">
                      <div className="print-report-brand">
                        <img src={logo} alt="" />
                        <div>
                          <span>PESO Beneficiary Records</span>
                          <h1>
                            {program === 'ALL'
                              ? 'AICS & TUPAD Records'
                              : `${program} Records`}
                          </h1>
                        </div>
                      </div>
                      <span className="print-report-page">
                        Results page {reportPage} of {pageCount}
                      </span>
                    </header>
                    <div className="print-report-meta">
                      <span>
                        <strong>Search:</strong> {query.trim() || 'All records'}
                      </span>
                      <span>
                        <strong>Rows:</strong> {(reportPage - 1) * pageSize + 1}
                        –
                        {Math.min(
                          (reportPage - 1) * pageSize + items.length,
                          total,
                        )}{' '}
                        of {total.toLocaleString('en-PH')}
                      </span>
                      <span>
                        <strong>Printed:</strong> {formatDate(new Date())}
                      </span>
                    </div>
                    <table className="print-record-table">
                      <thead>
                        <tr>
                          <th>No.</th>
                          <th>Beneficiary</th>
                          <th>Program</th>
                          <th>Birth date</th>
                          <th>Contact</th>
                          <th>Municipality / Barangay</th>
                          <th>Record ID</th>
                          <th>Record date</th>
                        </tr>
                      </thead>
                      <tbody>
                        {items.map((record, index) => (
                          <tr key={record.id}>
                            <td>{(reportPage - 1) * pageSize + index + 1}</td>
                            <td>{record.name}</td>
                            <td>{record.program}</td>
                            <td>{formatDate(record.birthdate)}</td>
                            <td>{record.contactNumber || '—'}</td>
                            <td>
                              {[record.cityMunicipality, record.barangay]
                                .filter(Boolean)
                                .join(', ') || '—'}
                            </td>
                            <td>{record.id.slice(0, 8).toUpperCase()}</td>
                            <td>{formatDate(record.recordDate)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    <footer className="print-report-footer">
                      PESO Beneficiary Records · Results page {reportPage} of{' '}
                      {pageCount}
                    </footer>
                  </article>
                ))}
              </div>
            </div>
          </>
        ) : (
          <form
            className="print-range-form"
            noValidate
            onSubmit={(event) => void createPreview(event)}
          >
            <p>
              Choose a single results page or a range. This search has{' '}
              {pageCount} page{pageCount === 1 ? '' : 's'} with {total} records.
            </p>
            <div className="print-range-fields">
              <label>
                From page
                <input
                  inputMode="numeric"
                  type="number"
                  value={fromPage}
                  onChange={(event) => setFromPage(event.target.value)}
                />
              </label>
              <span>to</span>
              <label>
                To page
                <input
                  inputMode="numeric"
                  type="number"
                  value={toPage}
                  onChange={(event) => setToPage(event.target.value)}
                />
              </label>
            </div>
            <span className="print-range-hint">
              Each results page contains up to {pageSize} records.
            </span>
            {error && (
              <p className="print-range-error" role="alert">
                {error}
              </p>
            )}
            <div className="print-range-actions">
              <button
                className="secondary-button"
                onClick={onClose}
                type="button"
              >
                Cancel
              </button>
              <button
                className="primary-button"
                disabled={loading}
                type="submit"
              >
                {loading ? 'Preparing preview…' : 'Preview pages'}
              </button>
            </div>
          </form>
        )}
      </section>
    </div>,
    document.body,
  );
}

function RecordDetailsPanel({ record }: { record: RecordDetails | null }) {
  if (!record) {
    return (
      <aside className="surface-card details-card details-empty">
        <div className="details-placeholder">
          <UsersRound size={23} />
        </div>
        <strong>Select a record</strong>
        <span>Choose a search result to see its details.</span>
      </aside>
    );
  }

  const address = [record.streetPurok, record.barangay, record.cityMunicipality]
    .filter(Boolean)
    .join(', ');

  return (
    <aside className="surface-card details-card">
      <div className="details-heading">
        <div className="details-avatar">
          {record.name
            .split(/\s+/)
            .map((part) => part[0])
            .slice(0, 2)
            .join('')}
        </div>
        <div>
          <h3>{record.name}</h3>
          <span>{record.id.slice(0, 8).toUpperCase()}</span>
        </div>
      </div>
      <span className={`program-tag ${record.program.toLowerCase()}`}>
        {record.program}
      </span>
      <div className="detail-section">
        <h4>Record information</h4>
        <Detail label="Birth date" value={formatDate(record.birthdate)} />
        <Detail label="Record date" value={formatDate(record.recordDate)} />
        <Detail label="Sex" value={readableLabel(record.sex)} />
        <Detail
          label="Civil status"
          value={readableLabel(record.civilStatus)}
        />
        <Detail label="Contact" value={record.contactNumber} />
      </div>
      <div className="detail-section">
        <h4>Address</h4>
        <p className="address-value">{address || 'No address recorded'}</p>
        <Detail label="Province" value={record.province} />
        <Detail label="Region" value={record.region} />
        <Detail label="District" value={record.district} />
      </div>
      <details className="detail-section source-row-details">
        <summary>Original spreadsheet details</summary>
        {Object.entries(record.raw).map(([label, value]) => (
          <Detail
            key={label}
            label={label}
            value={
              value === null || value === undefined
                ? null
                : typeof value === 'string'
                  ? value
                  : JSON.stringify(value)
            }
          />
        ))}
      </details>
    </aside>
  );
}

function Detail({
  label,
  value,
}: {
  label: string;
  value: string | null | undefined;
}) {
  return (
    <div className="detail-row">
      <span>{label}</span>
      <strong>{value || '—'}</strong>
    </div>
  );
}

function ImportWizard() {
  const [program, setProgram] = useState<Program>('AICS');
  const [selection, setSelection] = useState<Extract<
    WorkbookSelection,
    { cancelled: false }
  > | null>(null);
  const [sheetName, setSheetName] = useState('');
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [dragActive, setDragActive] = useState(false);

  const stageFile = async (load: () => Promise<WorkbookSelection>) => {
    setBusy(true);
    setError('');
    setSelection(null);
    setPreview(null);
    setResult(null);
    setSheetName('');
    try {
      const selected = await load();
      if (selected.cancelled) return;
      setSelection(selected);
      setSheetName(selected.sheets[0]?.name ?? '');
    } catch (reason) {
      const message =
        reason instanceof Error
          ? reason.message
          : 'Unable to read the workbook.';
      setError(
        message.includes("No handler registered for 'import:drop-file'")
          ? 'Close and reopen the app to load the drag-and-drop import handler.'
          : message,
      );
    } finally {
      setBusy(false);
    }
  };

  const selectFile = () =>
    stageFile(() =>
      request<WorkbookSelection>('import:select-file', { program }),
    );

  const handleDrop = (event: React.DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragActive(false);
    if (busy) return;

    const files = Array.from(event.dataTransfer.files);
    if (files.length !== 1) {
      setError('Drop one Excel workbook at a time.');
      return;
    }

    const file = files[0];
    if (!file) return;
    if (!file.name.toLowerCase().endsWith('.xlsx')) {
      setError('Only .xlsx workbooks are supported.');
      return;
    }
    if (file.size > 20 * 1024 * 1024) {
      setError('Workbook must be 20 MB or smaller.');
      return;
    }

    void stageFile(async () =>
      request<WorkbookSelection>('import:drop-file', {
        program,
        fileName: file.name,
        content: await file.arrayBuffer(),
      }),
    );
  };

  const createPreview = async () => {
    if (!selection || !sheetName) return;
    setBusy(true);
    setError('');
    setPreview(null);
    setResult(null);
    try {
      setPreview(
        await request<ImportPreview>('import:preview', {
          batchId: selection.batchId,
          sheetName,
        }),
      );
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : 'Unable to preview this sheet.',
      );
    } finally {
      setBusy(false);
    }
  };

  const commitImport = async () => {
    if (!preview) return;
    setBusy(true);
    setError('');
    try {
      const imported = await request<ImportResult>('import:commit', {
        batchId: preview.batchId,
      });
      setResult(imported);
      setSelection(null);
      setPreview(null);
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : 'Unable to import this workbook.',
      );
    } finally {
      setBusy(false);
    }
  };

  const changeProgram = (value: Program) => {
    setProgram(value);
    setSelection(null);
    setSheetName('');
    setPreview(null);
    setResult(null);
    setError('');
  };

  const canImport = !!preview && preview.rowCount > 0;

  return (
    <div className="page-stack">
      <div className="page-intro">
        <div>
          <p className="eyebrow">ADMINISTRATOR TOOL</p>
          <h2>Import spreadsheet records</h2>
          <p>
            Review the worksheet, then import every non-empty row. Original
            spreadsheet details are retained even when a value cannot be mapped
            to a standard field.
          </p>
        </div>
      </div>
      {error && <ErrorNotice message={error} onDismiss={() => setError('')} />}
      {result && (
        <div className="import-result">
          <CheckCircle2 size={19} />
          <div>
            <strong>Import finished</strong>
            <span>{result.imported} rows imported</span>
          </div>
        </div>
      )}
      <section className="surface-card import-card">
        <div className="import-card-heading">
          <div className="import-icon">
            <FileSpreadsheet size={21} />
          </div>
          <div>
            <h3>1. Select workbook</h3>
            <p>Excel .xlsx files up to 20 MB are supported.</p>
          </div>
        </div>
        <div className="import-controls">
          <label>
            Program
            <select
              value={program}
              disabled={busy}
              onChange={(event) =>
                changeProgram(event.target.value === 'TUPAD' ? 'TUPAD' : 'AICS')
              }
            >
              <option value="AICS">AICS</option>
              <option value="TUPAD">TUPAD</option>
            </select>
          </label>
          <button
            className="secondary-button"
            type="button"
            disabled={busy}
            onClick={() => void selectFile()}
          >
            <FileSpreadsheet size={16} />
            {selection ? 'Choose another file' : 'Choose Excel file'}
          </button>
        </div>
        <div
          aria-busy={busy}
          aria-label="Drop an Excel workbook here"
          className={`import-dropzone${dragActive ? ' drag-active' : ''}`}
          onDragEnter={(event) => {
            event.preventDefault();
            if (!busy) setDragActive(true);
          }}
          onDragOver={(event) => {
            event.preventDefault();
            event.dataTransfer.dropEffect = 'copy';
          }}
          onDragLeave={(event) => {
            if (
              !(event.relatedTarget instanceof Node) ||
              !event.currentTarget.contains(event.relatedTarget)
            ) {
              setDragActive(false);
            }
          }}
          onDrop={handleDrop}
          role="region"
        >
          <Upload size={19} />
          <div className="import-dropzone-copy">
            <strong>
              {dragActive
                ? 'Drop the workbook to select it'
                : 'Drag and drop an Excel workbook'}
            </strong>
            <span>
              One .xlsx file, up to 20 MB. You can also choose a file above.
            </span>
          </div>
        </div>
        {selection && (
          <div className="selected-workbook">
            <CheckCircle2 size={16} />
            <div>
              <strong>{selection.fileName}</strong>
              <span>
                {selection.sheets.length} matching worksheet
                {selection.sheets.length === 1 ? '' : 's'} found
              </span>
            </div>
          </div>
        )}
      </section>

      {selection && (
        <section className="surface-card import-card">
          <div className="import-card-heading">
            <div className="import-step">2</div>
            <div>
              <h3>Choose worksheet and preview</h3>
              <p>Preview the worksheet before importing every non-empty row.</p>
            </div>
          </div>
          <div className="import-controls">
            <label>
              Worksheet
              <select
                value={sheetName}
                disabled={busy}
                onChange={(event) => {
                  setSheetName(event.target.value);
                  setPreview(null);
                }}
              >
                {selection.sheets.map((sheet) => (
                  <option key={sheet.name} value={sheet.name}>
                    {sheet.name} ({sheet.rows} rows)
                  </option>
                ))}
              </select>
            </label>
            <button
              className="primary-button"
              type="button"
              disabled={busy || !sheetName}
              onClick={() => void createPreview()}
            >
              <Search size={16} />
              {busy ? 'Please wait…' : 'Preview worksheet'}
            </button>
          </div>
        </section>
      )}

      {preview && (
        <section className="surface-card import-card">
          <div className="import-card-heading">
            <div className="import-step">3</div>
            <div>
              <h3>Review and import</h3>
              <p>
                Rows with missing or unrecognized values are still imported.
                Their original spreadsheet values remain available in record
                details.
              </p>
            </div>
          </div>
          <div className="import-summary">
            <div>
              <strong>{preview.rowCount}</strong>
              <span>Rows to import</span>
            </div>
          </div>
          <div className="table-wrap import-preview-table">
            <table>
              <thead>
                <tr>
                  <th>Excel row</th>
                  <th>Name</th>
                  <th>Birthdate</th>
                  <th>Barangay</th>
                </tr>
              </thead>
              <tbody>
                {preview.rows.map((row) => (
                  <tr key={row.sourceRowNumber}>
                    <td>{row.sourceRowNumber}</td>
                    <td>
                      {row.name || `Unidentified row ${row.sourceRowNumber}`}
                    </td>
                    <td>{formatDate(row.birthdate)}</td>
                    <td>{row.barangay || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {preview.hasMore && (
              <p className="preview-limit">
                Showing the first 50 rows. Summary counts include the full
                worksheet.
              </p>
            )}
          </div>
          <div className="import-actions">
            <button
              className="primary-button"
              type="button"
              disabled={busy || !canImport}
              onClick={() => void commitImport()}
            >
              {busy ? 'Importing…' : `Import ${preview.rowCount} rows`}
            </button>
          </div>
        </section>
      )}
    </div>
  );
}

function ImportHistoryPage({
  onError,
}: {
  onError: (message: string) => void;
}) {
  const [batches, setBatches] = useState<ImportBatch[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    void request<ImportBatch[]>('import:history')
      .then((result) => {
        if (active) setBatches(result);
      })
      .catch((reason: unknown) => {
        if (active)
          onError(
            reason instanceof Error
              ? reason.message
              : 'Unable to load import history.',
          );
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [onError]);

  return (
    <section className="surface-card table-card history-card">
      <div className="table-heading">
        <div>
          <h3>Import batches</h3>
          <p>Audit trail of files previously loaded into this database.</p>
        </div>
        <span className="result-count">
          {loading ? 'Loading…' : `${batches.length} batches`}
        </span>
      </div>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Source file</th>
              <th>Program</th>
              <th>Status</th>
              <th>Imported by</th>
              <th>Date</th>
            </tr>
          </thead>
          <tbody>
            {batches.map((batch) => (
              <tr key={batch.id}>
                <td>
                  <strong>
                    {batch.fileName ||
                      `${readableLabel(batch.sourceType)} import`}
                  </strong>
                </td>
                <td>
                  <span
                    className={`program-tag ${batch.program.toLowerCase()}`}
                  >
                    {batch.program}
                  </span>
                </td>
                <td>
                  <span
                    className={`batch-status ${batch.status.toLowerCase()}`}
                  >
                    {readableLabel(batch.status)}
                  </span>
                </td>
                <td>{batch.importedBy || '—'}</td>
                <td>{formatDate(batch.createdAt)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {!loading && batches.length === 0 && (
          <EmptyState
            title="No import history"
            description="Completed and staged imports will be listed here."
          />
        )}
      </div>
    </section>
  );
}

function UserManagementPage({
  currentUser,
  onCurrentUserUpdate,
}: {
  currentUser: User;
  onCurrentUserUpdate: (user: User) => void;
}) {
  const [accounts, setAccounts] = useState<ManagedUser[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [fullName, setFullName] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [role, setRole] = useState<'admin' | 'staff'>('staff');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState<{
    fullName: string;
    username: string;
    role: 'admin' | 'staff';
    isActive: boolean;
  } | null>(null);
  const [resettingId, setResettingId] = useState<string | null>(null);
  const [newPassword, setNewPassword] = useState('');
  const [confirmNewPassword, setConfirmNewPassword] = useState('');

  const refresh = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      setAccounts(await request<ManagedUser[]>('users:list'));
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : 'Unable to load user accounts.',
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const createAccount = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError('');
    setNotice('');
    const parsed = createUserFormSchema.safeParse({
      fullName,
      username,
      password,
      confirmPassword,
      role,
    });
    if (!parsed.success) {
      setError(zodErrorMessage(parsed.error));
      return;
    }
    setBusy(true);
    try {
      await request<{ userId: string }>('users:create', {
        fullName: parsed.data.fullName,
        username: parsed.data.username,
        password: parsed.data.password,
        role: parsed.data.role,
      });
      setFullName('');
      setUsername('');
      setPassword('');
      setConfirmPassword('');
      setRole('staff');
      setNotice('User account created. The password was securely hashed.');
      await refresh();
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : 'Unable to create the account.',
      );
    } finally {
      setBusy(false);
    }
  };

  const beginEdit = (account: ManagedUser) => {
    setEditingId(account.id);
    setResettingId(null);
    setDraft({
      fullName: account.fullName,
      username: account.username,
      role: account.role,
      isActive: account.isActive,
    });
    setError('');
    setNotice('');
  };

  const saveAccount = async (
    event: React.FormEvent<HTMLFormElement>,
    account: ManagedUser,
  ) => {
    event.preventDefault();
    if (!draft) return;
    setError('');
    setNotice('');
    const parsed = updateUserFormSchema.safeParse({
      userId: account.id,
      ...draft,
    });
    if (!parsed.success) {
      setError(zodErrorMessage(parsed.error));
      return;
    }

    setBusy(true);
    try {
      const updated = await request<{
        userId: string;
        fullName: string;
        username: string;
        role: 'admin' | 'staff';
        isActive: boolean;
      }>('users:update', parsed.data);
      setAccounts((existing) =>
        existing.map((item) =>
          item.id === account.id
            ? {
                ...item,
                fullName: updated.fullName,
                username: updated.username,
                role: updated.role,
                isActive: updated.isActive,
                updatedAt: new Date(),
              }
            : item,
        ),
      );
      if (updated.userId === currentUser.userId) {
        onCurrentUserUpdate({
          ...currentUser,
          fullName: updated.fullName,
          username: updated.username,
          role: updated.role,
        });
      }
      setEditingId(null);
      setDraft(null);
      setNotice('Account details updated.');
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : 'Unable to update the account.',
      );
    } finally {
      setBusy(false);
    }
  };

  const resetAccountPassword = async (
    event: React.FormEvent<HTMLFormElement>,
    account: ManagedUser,
  ) => {
    event.preventDefault();
    setError('');
    setNotice('');
    const parsed = resetPasswordFormSchema.safeParse({
      userId: account.id,
      password: newPassword,
      confirmPassword: confirmNewPassword,
    });
    if (!parsed.success) {
      setError(zodErrorMessage(parsed.error));
      return;
    }
    setBusy(true);
    try {
      await request<{ userId: string; passwordReset: boolean }>(
        'users:reset-password',
        { userId: parsed.data.userId, password: parsed.data.password },
      );
      setNewPassword('');
      setConfirmNewPassword('');
      setResettingId(null);
      setNotice(
        `Password reset for ${account.username}. The new password is securely hashed.`,
      );
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : 'Unable to reset the password.',
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="page-stack">
      <div className="page-intro">
        <div>
          <p className="eyebrow">ADMINISTRATOR TOOL</p>
          <h2>User accounts</h2>
          <p>
            Create accounts, update usernames and roles, and reset passwords.
            Passwords are never displayed or stored as plain text.
          </p>
        </div>
        <button
          className="secondary-button"
          type="button"
          disabled={loading || busy}
          onClick={() => void refresh()}
        >
          <RefreshCw size={16} /> Refresh
        </button>
      </div>
      {error && <ErrorNotice message={error} onDismiss={() => setError('')} />}
      {notice && (
        <div className="user-notice" role="status">
          <CheckCircle2 size={16} />
          {notice}
        </div>
      )}

      <section className="surface-card user-create-card">
        <div className="table-heading">
          <div>
            <h3>Create account</h3>
            <p>New passwords must be at least 12 characters.</p>
          </div>
        </div>
        <form className="user-create-form" noValidate onSubmit={createAccount}>
          <label>
            Full name
            <input
              value={fullName}
              onChange={(event) => setFullName(event.target.value)}
            />
          </label>
          <label>
            Username
            <input
              value={username}
              onChange={(event) => setUsername(event.target.value)}
            />
          </label>
          <label>
            Role
            <select
              value={role}
              onChange={(event) =>
                setRole(event.target.value === 'admin' ? 'admin' : 'staff')
              }
            >
              <option value="staff">Staff</option>
              <option value="admin">Administrator</option>
            </select>
          </label>
          <label>
            Password
            <PasswordInput
              autoComplete="new-password"
              value={password}
              onChange={setPassword}
            />
          </label>
          <label>
            Confirm password
            <PasswordInput
              autoComplete="new-password"
              value={confirmPassword}
              onChange={setConfirmPassword}
            />
          </label>
          <button className="primary-button" type="submit" disabled={busy}>
            {busy ? 'Saving…' : 'Create account'}
          </button>
        </form>
      </section>

      <section className="surface-card user-list-card">
        <div className="table-heading">
          <div>
            <h3>Existing accounts</h3>
            <p>
              Passwords cannot be recovered; set a new one with Reset password.
            </p>
          </div>
          <span className="result-count">
            {loading ? 'Loading…' : `${accounts.length} accounts`}
          </span>
        </div>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Name</th>
                <th>Username</th>
                <th>Role</th>
                <th>Status</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {accounts.map((account) => (
                <Fragment key={account.id}>
                  <tr>
                    <td>{account.fullName}</td>
                    <td>{account.username}</td>
                    <td>{readableLabel(account.role)}</td>
                    <td>
                      <span
                        className={`batch-status ${account.isActive ? 'committed' : 'failed'}`}
                      >
                        {account.isActive ? 'Active' : 'Inactive'}
                      </span>
                    </td>
                    <td className="user-actions">
                      <button
                        className="text-button"
                        type="button"
                        disabled={busy}
                        onClick={() => beginEdit(account)}
                      >
                        Edit
                      </button>
                      <button
                        className="text-button"
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          setEditingId(null);
                          setDraft(null);
                          setResettingId(
                            resettingId === account.id ? null : account.id,
                          );
                          setNewPassword('');
                          setConfirmNewPassword('');
                          setError('');
                        }}
                      >
                        {resettingId === account.id
                          ? 'Cancel reset'
                          : 'Reset password'}
                      </button>
                    </td>
                  </tr>
                  {editingId === account.id && draft && (
                    <tr className="user-editor-row">
                      <td colSpan={5}>
                        <form
                          className="user-inline-form"
                          noValidate
                          onSubmit={(event) => void saveAccount(event, account)}
                        >
                          <label>
                            Full name
                            <input
                              value={draft.fullName}
                              onChange={(event) =>
                                setDraft({
                                  ...draft,
                                  fullName: event.target.value,
                                })
                              }
                            />
                          </label>
                          <label>
                            Username
                            <input
                              value={draft.username}
                              onChange={(event) =>
                                setDraft({
                                  ...draft,
                                  username: event.target.value,
                                })
                              }
                            />
                          </label>
                          <label>
                            Role
                            <select
                              disabled={account.id === currentUser.userId}
                              value={draft.role}
                              onChange={(event) =>
                                setDraft({
                                  ...draft,
                                  role:
                                    event.target.value === 'admin'
                                      ? 'admin'
                                      : 'staff',
                                })
                              }
                            >
                              <option value="staff">Staff</option>
                              <option value="admin">Administrator</option>
                            </select>
                          </label>
                          <label>
                            Status
                            <select
                              disabled={account.id === currentUser.userId}
                              value={draft.isActive ? 'active' : 'inactive'}
                              onChange={(event) =>
                                setDraft({
                                  ...draft,
                                  isActive: event.target.value === 'active',
                                })
                              }
                            >
                              <option value="active">Active</option>
                              <option value="inactive">Inactive</option>
                            </select>
                          </label>
                          <div className="user-form-actions">
                            <button
                              className="primary-button"
                              type="submit"
                              disabled={busy}
                            >
                              Save changes
                            </button>
                            <button
                              className="secondary-button"
                              type="button"
                              disabled={busy}
                              onClick={() => {
                                setEditingId(null);
                                setDraft(null);
                              }}
                            >
                              Cancel
                            </button>
                          </div>
                        </form>
                      </td>
                    </tr>
                  )}
                  {resettingId === account.id && (
                    <tr className="user-editor-row">
                      <td colSpan={5}>
                        <form
                          className="user-inline-form password-reset-form"
                          noValidate
                          onSubmit={(event) =>
                            void resetAccountPassword(event, account)
                          }
                        >
                          <label>
                            New password for {account.username}
                            <PasswordInput
                              autoComplete="new-password"
                              value={newPassword}
                              onChange={setNewPassword}
                            />
                          </label>
                          <label>
                            Confirm new password
                            <PasswordInput
                              autoComplete="new-password"
                              value={confirmNewPassword}
                              onChange={setConfirmNewPassword}
                            />
                          </label>
                          <div className="user-form-actions">
                            <button
                              className="primary-button"
                              type="submit"
                              disabled={busy}
                            >
                              {busy ? 'Saving…' : 'Save new password'}
                            </button>
                          </div>
                        </form>
                      </td>
                    </tr>
                  )}
                </Fragment>
              ))}
            </tbody>
          </table>
          {!loading && accounts.length === 0 && (
            <EmptyState
              title="No user accounts"
              description="Create an account to give a staff member access."
            />
          )}
        </div>
      </section>
    </div>
  );
}

function SettingsPage({
  status,
  user,
  onRefresh,
}: {
  status: SystemStatus | null;
  user: User | null;
  onRefresh: () => Promise<void>;
}) {
  const [refreshing, setRefreshing] = useState(false);
  const refresh = async () => {
    setRefreshing(true);
    await onRefresh();
    setRefreshing(false);
  };

  return (
    <div className="settings-grid">
      <section className="surface-card settings-card">
        <p className="eyebrow">CONNECTION</p>
        <h3>Local PostgreSQL</h3>
        <p className="settings-description">
          The app connects directly to the configured PostgreSQL database.
          Credentials are not shown here.
        </p>
        <div className="connection-detail">
          <span
            className={`connection-indicator ${status?.connected && status.schemaReady ? 'ok' : 'not-ok'}`}
          />
          <div>
            <strong>
              {status?.connected && status.schemaReady
                ? 'Connected and ready'
                : 'Needs attention'}
            </strong>
            <span>{status?.message || 'Connection status unavailable.'}</span>
          </div>
        </div>
        <button
          className="secondary-button"
          type="button"
          onClick={() => void refresh()}
          disabled={refreshing}
        >
          <RefreshCw size={16} />{' '}
          {refreshing ? 'Checking…' : 'Check connection'}
        </button>
      </section>
      <section className="surface-card settings-card">
        <p className="eyebrow">ACCOUNT</p>
        <h3>Signed in as</h3>
        <div className="account-setting">
          <div className="account-avatar">
            {user?.fullName
              .split(/\s+/)
              .map((part) => part[0])
              .slice(0, 2)
              .join('')}
          </div>
          <div>
            <strong>{user?.fullName}</strong>
            <span>
              {user?.username} · {user?.role}
            </span>
          </div>
        </div>
        <p className="muted-copy">
          Your session expires after 15 minutes without activity.
        </p>
      </section>
    </div>
  );
}

function HelpPage() {
  return (
    <section className="surface-card notice-card help-card">
      <div className="notice-icon">
        <CircleHelp size={23} />
      </div>
      <p className="eyebrow">QUICK HELP</p>
      <h2>Using beneficiary records</h2>
      <ol>
        <li>
          Use Search records to search all AICS and TUPAD records by name,
          contact, location, occupation, record ID, or other imported details.
        </li>
        <li>
          Matching AICS and TUPAD records appear together. TUPAD ID and payment
          account numbers remain protected and are not searchable.
        </li>
        <li>
          Select a result to see the details saved for that imported record.
        </li>
        <li>
          Use Print pages to choose a page or range, review the preview, and
          print. Export current page saves visible search results as a CSV file.
        </li>
        <li>
          Administrators can use Manage users to create accounts and reset
          passwords. Existing passwords cannot be viewed.
        </li>
      </ol>
      <p className="muted-copy">
        Use Import data to preview a workbook and review row status before
        importing records.
      </p>
    </section>
  );
}

function EmptyState({
  title,
  description,
}: {
  title: string;
  description: string;
}) {
  return (
    <div className="empty-state">
      <Search size={22} />
      <strong>{title}</strong>
      <span>{description}</span>
    </div>
  );
}

function ErrorNotice({
  message,
  onDismiss,
}: {
  message: string;
  onDismiss?: () => void;
}) {
  return (
    <div className="error-notice" role="alert">
      <AlertCircle size={17} />
      <span>{message}</span>
      {onDismiss && (
        <button type="button" onClick={onDismiss} aria-label="Dismiss error">
          <X size={15} />
        </button>
      )}
    </div>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

# PESO Beneficiary Records System

A Windows desktop application for managing and searching PESO beneficiary records in a
local PostgreSQL database.

## Available features

- Database connection and schema status
- Login-first startup and administrator sign-in
- Administrator-only user management with account activation and password resets
- Database-backed dashboard and paginated AICS/TUPAD record search
- Record details and CSV export of the visible search page
- Administrator-only XLSX import with worksheet preview, all-row imports, and previously imported filename detection
- Administrator-only import history
- First-run administrator creation

Imports use the AICS and TUPAD column layouts supplied for this project. The importer rejects
workbooks that do not match those layouts, imports every non-empty row, and stops a workbook
whose filename or exact contents have already been committed to the database. TUPAD ID and
payment account values are encrypted with an operating-system-protected key before database
storage. The app does not create sample or fabricated beneficiary data.

Packaged Windows releases bundle the PostgreSQL 19 server runtime. On first launch the app
creates an empty database in the current Windows user's application-data folder, applies the
included migrations, and starts the server on loopback only. Each Windows user/computer has a
separate database; data is not synchronized or included in the installer. Development runs
continue to use `BMS_DATABASE_URL` from `.env`.

Administrators can create staff or admin accounts, update usernames and roles,
activate or deactivate accounts, and reset passwords from Manage users. Passwords
are stored only as Argon2 hashes and cannot be viewed or recovered; admins set a
new password when a reset is needed. The last active administrator cannot be
removed or deactivated.

## Build and validation

```powershell
npm run typecheck
npm run lint
npm run package
```

The package step stages the PostgreSQL runtime from `C:\Program Files\PostgreSQL\19`.
Set `POSTGRESQL_RUNTIME_DIR` if it is installed elsewhere. Only the server runtime and
license files are packaged; the local PostgreSQL data directory is never copied.
Each Forge package or make run writes to a unique subfolder under `out/`, so a new build
does not need to replace a packaged application that is still running.

## Windows installer

The Windows installer uses NSIS and presents the Application Terms of Use and Privacy
Notice in `installer/terms-and-privacy.txt` for acceptance. The notice describes the
Application's local storage and data handling; the Application operator remains
responsible for deciding how it is used and managing records, access, retention, and
backups. Build the Windows installer with:

```powershell
npm run make:win
```

For installer-layout testing only, `npm run make:win:draft` builds a separately named
draft preview under `out/installer-draft/`. Do not distribute or use that preview with
live beneficiary information.

The installer is per-user and does not require the PostgreSQL server to be separately
installed. On uninstall, it warns that the local database may be permanently deleted;
the user can choose to keep it. Database migrations run automatically on application
startup, but no beneficiary records are preloaded.

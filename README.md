# PESO Beneficiary Records

A desktop application for searching beneficiary records stored in a local PostgreSQL database.
The application uses Electron, React, Drizzle ORM, and the PostgreSQL driver.

## Local setup

1. Install PostgreSQL and create a database, for example `peso_beneficiary_records`.
2. Copy `.env.example` to `.env` and set `BMS_DATABASE_URL` to your local connection string:

   ```text
   postgresql://postgres:YOUR_PASSWORD@localhost:5432/peso_beneficiary_records
   ```

3. Install dependencies and apply the existing schema:

   ```powershell
   npm install
   npm run db:migrate
   npm run admin:seed
   ```

   `admin:seed` prompts for the initial administrator details in the terminal.
   The password is not echoed and is stored as an Argon2 hash. Run this only
   when the database has no users.

4. Start the application. It always opens on the login screen:

   ```powershell
   npm start
   ```

If the database has no user accounts, the login screen tells you to run
`npm run admin:seed`. Once the initial admin exists, sign in through the app.
Administrators can create and manage later accounts in the Manage users area.
Use a unique password with at least 12 characters.

The development app reads `.env` from the project directory. A packaged application does not
include `.env`; configure `BMS_DATABASE_URL` in the Windows environment before launching it.
Do not commit `.env` or send the connection string to anyone.

## Available features

- Database connection and schema status
- Login-first startup and administrator sign-in
- Administrator-only user management with account activation and password resets
- Database-backed dashboard and paginated AICS/TUPAD record search
- Record details and CSV export of the visible search page
- Administrator-only XLSX import with worksheet preview, validation, duplicate detection, and all-or-nothing or partial import modes
- Administrator-only import history

Imports use the AICS and TUPAD column layouts supplied for this project. The importer rejects
workbooks that do not match those layouts, displays row validation and duplicate counts before
writing, and never shows ID or e-payment account values in the preview. TUPAD ID and payment
account values are encrypted with an operating-system-protected key before database storage.
Because real workbook files were not provided for validation, test both templates on a copy of
your database first, especially AICS family-member columns. The app does not create sample or
fabricated beneficiary data.

Administrators can create staff or admin accounts, update usernames and roles,
activate or deactivate accounts, and reset passwords from Manage users. Passwords
are stored only as Argon2 hashes and cannot be viewed or recovered; admins set a
new password when a reset is needed. The last active administrator cannot be
removed or deactivated.

## Validation and packaging

```powershell
npm run typecheck
npm run lint
npm run package
```

Database migrations are not run automatically by the app. Review schema changes and apply
migrations explicitly before using a new release.

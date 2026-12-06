# Assumptions and open questions (BMS)

## Scope (confirmed)

- No person registry and no AICS/TUPAD entry forms.
- Only an administrator imports Excel files (upload, drag-drop, paste). Every imported row becomes a record in the database.
- Every signed-in user can search. Search has a program filter: ALL, AICS, TUPAD. "ALL" shows the full details of matching AICS and TUPAD records together, so staff can see who already joined.

## Defaults used until confirmed

1. Each Excel row = one record. The same person can appear in several records; the UI groups results by name + birthdate for display only. Nothing is merged in the database.
2. Re-import protection: unique (program, row_fingerprint) plus the file SHA-256 on the batch. Duplicate rows are listed in import_rows, never silently dropped.
3. TUPAD "Dependent" and its relationship are stored verbatim (dependent_raw, relationship_to_dependent_raw).
4. Original Excel row is kept in beneficiary_records.raw with its row number.
5. Roles: admin (import, users, backup, audit) and staff (search/view). Staff cannot import.
6. One workstation = one local PostgreSQL on localhost.
7. TUPAD ID number and e-payment account are encrypted at the app layer.
8. Six-month participation monitoring is deferred; it becomes a date-filtered search on records.

## Open questions

- Sample AICS and TUPAD worksheets (headers, date formats, whether family members are separate rows).
- Should staff be allowed to see ID numbers and e-payment accounts, or admin only?
- Should staff be able to print or export search results?

## Status

The app now has a PostgreSQL-backed dashboard/search, record details, database health status,
administrator login and first-run setup, and administrator import-history viewing. Type-checking,
Drizzle schema generation, and Windows production packaging have been verified. The local
database connection was verified; no beneficiary data was present during that check. Importing
workbooks remains intentionally disabled until representative AICS and TUPAD files are mapped
and tested.

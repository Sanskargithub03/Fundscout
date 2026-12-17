# Data inventory, processing and safeguards

This is not legal advice. Review it against India's Digital Personal Data Protection Act 2023 and its rules, and against any international requirements, before launch.

## What is collected and why

| Data | Purpose | Who can see it | Where stored | Retention (proposed, needs your decision) |
|---|---|---|---|---|
| Account: name, email, password hash, MFA secret (encrypted) | Sign-in | The user; platform admins see staff accounts only | PostgreSQL | Until account deletion |
| Startup profile and dated facts (revenue, team size, …) | Matching and eligibility checks | Workspace members | PostgreSQL | Until workspace deletion |
| Optional sensitive fields (e.g. women-led) | Only for explicit eligibility rules | Workspace members | PostgreSQL | Until removed or workspace deleted |
| Pitch decks, documents, screenshots | Profile suggestions, deck guidance, submission records | Workspace members (download via 5-minute links) | Encrypted object store | Until deleted with the workspace |
| Extracted deck text | Deck guidance | Workspace members | PostgreSQL (`document_versions.extracted_text`) | Same as file |
| Application notes, answers, submission snapshots | Tracking and proof of what was sent | Workspace members | PostgreSQL | Until workspace deletion |
| Intake URLs and extracted fields | Capture opportunities | Workspace members | PostgreSQL | 12 months proposed |
| Audit events (IDs, action, IP; no contents) | Security | Platform admins | PostgreSQL (append-only) | 1–2 years proposed |
| Public source snapshots | Change detection | Curators | Encrypted object store | 90 days proposed |

## Safeguards in this MVP

* Workspace authorisation is checked server-side on every request from the database; it is never cached in the session or trusted from the UI. Other workspaces get 404 so they cannot learn that a workspace exists. This is covered by tests.
* Staff have no default workspace access. An owner can grant a specific platform admin time-boxed, read-only access; each page view is audited.
* Files are encrypted at rest with AES-256-GCM, never served inline, and always sent with `Content-Type: application/octet-stream` and an attachment header.
* Upload type is checked by magic bytes and size is limited. Macro-enabled Office files are quarantined, and files are scanned with ClamAV when configured.
* Strict CSP with no scripts, output escaping by default, CSRF tokens, `SameSite=Lax` HttpOnly cookies (`Secure` in production), session regeneration on login, and login lockout.
* Outbound fetching is SSRF-safe (see `src/lib/safeFetch.ts`), respects robots.txt and never logs in.
* Logs record method, path with IDs replaced, and error class only; never request bodies or file contents.
* Data is never used for training. AI extraction is off by default; when enabled it requires per-file consent and PII redaction. Check that the provider's terms give no retention and no training before enabling it.
* Owners get a full JSON export and permanent deletion.

## Gaps before production

Row-level security, KMS-managed keys with rotation, backup deletion timelines, a DPIA, a sub-processor list, a breach response runbook, penetration testing, and a written retention policy.

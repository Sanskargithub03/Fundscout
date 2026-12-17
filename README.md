# FundScout (MVP)

FundScout helps startup teams find, assess and track funding: grants, government schemes, accelerators, investors, loans and prizes, in India first and internationally on request. It explains fit and eligibility using sources, shows deadlines and when each item was last checked, and keeps a permanent record of every application and the exact files submitted.

> **Status:** working MVP for local use and pilots. The catalog has **2 real, source-verified records** and **9 synthetic demo records**, which are clearly marked. Coverage is not broad yet. See "Demo vs live" below.

## Features

| Area | What works |
|---|---|
| Accounts & workspaces | Sign-up/sign-in, server-side sessions, CSRF, lockout after 5 failed logins, TOTP MFA (required for staff), roles: owner / fundraising teammate / read-only, membership management |
| Startup profile | Company, business and fundraising fields with "Unknown" allowed; India-only or India-plus-international with a ranking preference; dated, versioned facts (revenue, team size, etc.) marked self-reported, verified or unknown; full fact history |
| Master deck | PDF/PPTX upload with explicit consent → suggested profile fields with an excerpt and slide number for each → nothing is saved until the user ticks and confirms. Confirmed values are saved as self-reported, with provenance |
| Find funding | Three separate tabs: open calls & schemes, rolling & investor leads, and historical funding leads. Full-text search plus filters for type, stage, sector, status, geography, fit, eligibility, deadline window and verification. Save and dismiss |
| Fit & eligibility | 1–5 fit score from 6 weighted factors, with per-factor explanations (weights are configurable per workspace). Eligibility is shown separately: Eligible / Likely eligible / Potential blocker / Not eligible / Cannot determine, with a checklist that shows the source requirement, the profile value, the result and the evidence link for each rule. Blocker ranking policy is transparent and configurable. Amounts are never compared across currencies |
| Deadlines & freshness | Exact date with timezone; relative time only when the deadline is confirmed or source-reported; labels for confirmed / source-reported / inferred / rolling / unknown; "last checked" with stale warnings |
| Deck guidance | Per opportunity: funder-published requirements mapped to slides (missing, brief or covered), general suggestions labelled as *not* requirements, revenue inconsistencies between deck and profile, and missing information the startup must supply. Opportunity-specific working copies leave the master deck untouched |
| Link / poster intake | Paste a public URL (SSRF-safe fetch, robots.txt respected, no logins bypassed) or upload a PNG/JPG (QR decoded locally and **not opened** until the user asks; OCR used if `tesseract` is installed). Extracted fields come with evidence and confidence. The user confirms them into a private, workspace-only record. Manual entry fallback |
| Tracking | Application statuses (Researching → Archived) with history, notes, follow-up dates and recorded answers. Immutable submission snapshots (DB trigger) with exact document versions, SHA-256 checksums, timestamps and uploader. Separate investor pipeline. No outreach or submission is ever automated |
| Documents | Encrypted at rest (AES-256-GCM), version history, slide-level change summary, 5-minute user-bound download links, always served as attachments, type sniffing by magic bytes, macro-enabled Office files quarantined, optional ClamAV scanning |
| Notifications | In-app notifications for new high-fit matches, deadline reminders (7/3/1 days), changes to saved items, follow-ups and finished extractions. Per-user opt-in. Email is a preference flag only; no email provider is wired yet |
| Admin / curation | Source catalog (manual, web-page monitor, RSS) with cadence, freshness, policy notes, pause/resume, "check now", 30-day health and errors. Review queue (source changes, new items, stale, errors). Organisation and opportunity editing with criteria, deck requirements and evidence. Version history with changed fields; critical changes notify workspaces that saved the item. Duplicate detection and merging that keeps provenance. Audit log and staff roles (platform admin only) |
| Privacy controls | Staff have no default workspace access. Owners can grant time-boxed, read-only, audited support access. Full JSON export, permanent workspace deletion (including encrypted files), and an append-only audit log with no content values |

## Run it locally

Requirements: Node 20+ and PostgreSQL 14+ (tested on Node 22 and PostgreSQL 16).

```bash
# 1. Database
createuser fundscout --pwprompt
createdb -O fundscout fundscout
createdb -O fundscout fundscout_test   # for tests
psql -d fundscout -c "CREATE EXTENSION IF NOT EXISTS citext; CREATE EXTENSION IF NOT EXISTS pgcrypto;"   # needs superuser once
psql -d fundscout_test -c "CREATE EXTENSION IF NOT EXISTS citext; CREATE EXTENSION IF NOT EXISTS pgcrypto;"

# 2. App
npm install
cp .env.example .env          # then fill in the values (see below)
npm run migrate
npm run seed                  # SYNTHETIC demo data; prints demo logins and a password
npm run seed:catalog          # real, source-verified starter records
npm run dev                   # web app on http://localhost:3000
npm run worker                # in a second terminal: scheduler + background jobs

npm test                      # 40 unit, integration and security tests (uses fundscout_test)
npm run typecheck
```

Demo logins are `founder@`, `teammate@`, `advisor@`, `curator@` and `admin@demo.fundscout.invalid`. Set `SEED_PASSWORD=...` to choose the password; otherwise one is generated and printed. Curator and admin accounts must set up an authenticator app on first sign-in.

## Shareable demo site

`npx tsx scripts/export-static.ts` signs in as the synthetic demo founder and curator, crawls their pages, and writes one read-only file, `dist-static/index.html`, opening on a plain-English "How it works" guide. Forms in it do nothing. It is hosted on GitHub Pages at https://sanskargithub03.github.io/Fundscout/ (from `site/index.html` via `.github/workflows/pages.yml`) and as a claude.ai artifact (https://claude.ai/artifact/YA6o1BiENBfZ3ddzVQsFiT). Running the full app online (sign-up, saving, uploads) needs a Node host with PostgreSQL; see docs/ARCHITECTURE.md.

## Environment variables

| Variable | Required | How to get it |
|---|---|---|
| `DATABASE_URL` | yes | Your PostgreSQL connection string. In AWS, use RDS and read it from Secrets Manager |
| `SESSION_SECRET` | yes | `openssl rand -hex 32` |
| `DATA_ENCRYPTION_KEY` | yes | `openssl rand -hex 32` (64 hex chars). Encrypts files and MFA secrets. **Losing it makes stored files unreadable.** In AWS, keep it in KMS/Secrets Manager |
| `DOWNLOAD_SIGNING_KEY` | yes | `openssl rand -hex 32` |
| `APP_BASE_URL`, `PORT`, `NODE_ENV` | no | Defaults: `http://localhost:3000`, `3000`, `development`. Use `production` behind HTTPS (secure cookies, HSTS) |
| `STORAGE_DRIVER`, `STORAGE_DIR` | no | `local` and `./storage`. S3 is an interface stub (see docs) |
| `MAX_UPLOAD_MB` | no | Default 20 |
| `CLAMD_ADDRESS` | no | `host:3310` of a ClamAV daemon. Without it, files are marked "Not scanned" |
| `AI_PROVIDER`, `ANTHROPIC_API_KEY`, `ANTHROPIC_MODEL` | no | Set `AI_PROVIDER=anthropic` and a key from console.anthropic.com to use LLM extraction. It is off by default, needs consent for each file, redacts emails and phone numbers first, and drops any proposal whose excerpt is not found in the text |
| `FETCH_USER_AGENT`, `FETCH_MAX_BYTES`, `FETCH_TIMEOUT_MS` | no | Outbound fetcher identity and limits. Put a real contact URL in the user agent before monitoring third-party sites |
| `REQUIRE_ADMIN_MFA` | no | Default `true`. Keep it on |

## Demo vs live

* **Synthetic demo data** (`npm run seed`): 7 organisations, 9 opportunity records, 2 sources and 1 workspace. Every name starts with `[DEMO]`, the records carry `is_demo=true` and show a "DEMO DATA — not real" badge, and every URL uses the reserved `.invalid` domain. They demonstrate each lead type, the ₹40 lakh vs ₹50 lakh revenue blocker, an inferred deadline, a stale record, an international prize in USD (not compared with INR) and a historical lead.
* **Real catalog entries** (`npm run seed:catalog`, checked 17 Dec 2026 against official pages):
  * *Startup India Seed Fund Scheme*: eligibility rules and amounts from the official guidelines PDF. Status: unknown (the portal is JavaScript-only, so it was not machine-readable).
  * *BIRAC Biotechnology Ignition Grant*: amount and duration from birac.nic.in. The site says calls open on 1 Jan and 1 Jul. Status: unknown, and no deadline is asserted.
  * *Credit Guarantee Scheme for Startups*: organisation only, marked secondary. Limits are not recorded because only a blog post was read.
  * Their 3 sources are **draft/manual**. **No live connector is active or has been run against a real site.** The web-page and RSS connectors are implemented and tested only for their safety rules (SSRF, robots.txt). A curator should review each site's terms before activating it.
* **Your funding list** (`npm run import:sources -- <file.xlsx> <batch>`): 207 rows imported into `catalog_imports` as *unverified drafts*, keeping every original column and note (`original_row`). The 12 named individual angels are marked *excluded* and not researched (personal profiles are out of scope). Curators review rows at **Admin → Imported source lists**; a row can only be marked *verified* with both an official website and an official evidence page. Unverified rows never appear in founder-facing search.
  * **Batch 1** (`npm run verify:batch1`, checked 17 Dec 2026): 42 priority rows read on official sites. 26 verified (organisation + draft manual source created, URL and check date recorded); 16 need follow-up (site JavaScript-only, blocked by robots.txt, erroring, or details not confirmed). 11 investors/programmes are published as *Potential investor lead* with status unknown, never as open calls. Differences from your list are stored per row (e.g. Mudra page says up to ₹10 lakh, not ₹20 lakh; NIDHI-SSS is now NIDHI-SSP; LetsVenture is now LVX).
  * **Batch 2** (`npm run verify:batch2`, checked 17 Dec 2026): 40 rows (central schemes, state programmes, incubators and accelerators). 27 verified, 13 need follow-up (JavaScript-only portals, outdated policy pages, or no official site found). 7 more programmes published as *Potential investor lead*. Running total: 53 verified, 29 follow-up, 113 unverified, 12 excluded; 18 leads.
  * **Batch 3** (`npm run verify:batch3`, checked 17 Dec 2026): 35 VC firms and seed funds on their own websites. 25 verified and published as *Potential investor lead* (with stage, sector and cheque size only where the site states them), 10 need follow-up (site unreadable or not found). Running total: 78 verified, 39 follow-up, 78 unverified, 12 excluded; 43 leads.
* Historical funding research (5 years) has a data model and UI, but **no real historical records have been researched yet**.

## Known limitations

* Coverage is tiny. The broad India and international research in PRD section 7 has not been done; this MVP builds the machinery for it.
* Extraction is rule-based by default (keywords and regexes), so expect misses. Every suggestion goes through human review.
* OCR needs `tesseract` on the server. Image-only PDF decks are not OCR'd.
* JavaScript-rendered pages (such as the SISFS portal) can't be read by the fetcher. Use manual curation or an official API.
* No email delivery yet (in-app notifications only). No invitation emails: members must already have accounts.
* PostgreSQL row-level security is not enabled yet. Isolation is enforced in every route and covered by tests. RLS is recommended as defence in depth.
* Malware scanning only happens if ClamAV is configured. Unscanned files are labelled and are only ever downloaded as attachments.
* "Delete workspace" removes database rows and encrypted files immediately. Backups expire under the operator's retention policy, which still has to be defined.
* Currency conversion is intentionally not done.
* Not load-tested. Search ranks up to 500 filtered records in memory.

## What I still need from you

1. **The initial Indian source list**, plus any sources you specifically want included (ministries, state startup missions, incubators, angel networks, banks/NBFCs, foundations).
2. **Weights and blocker policy approval.** Current weights: sector 25, stage 15, geography 15, funding 20, theme 10, timing 15. Current policy: a hard "not met" with high-confidence wording means "Not eligible", ranked at half its score.
3. **Freshness targets** per source type, and how often to recheck near deadlines (currently: within 3 days, at most every 24h).
4. **Retention periods** for decks, screenshots, intake records and backups.
5. **Cloud and region decision** (AWS ap-south-1 Mumbai is proposed) and whether email is needed at launch.
6. Whether **AI extraction** may be enabled, and with which provider and terms.

See `docs/ARCHITECTURE.md` and `docs/PRIVACY.md`.

## Deploy the full app on Render

`render.yaml` is a Render Blueprint that creates the web app and a PostgreSQL database in Render's Singapore region.

1. Sign up at render.com with GitHub and allow access to this repository.
2. In the dashboard choose **New > Blueprint**, then pick this repository. Render reads `render.yaml`.
3. When asked, enter `ADMIN_EMAIL` and `ADMIN_PASSWORD` (at least 12 characters). This becomes the first curator/admin login. You must set up two-factor sign-in the first time you log in.
4. Click **Apply**. The first build takes a few minutes. On first start the app applies migrations and loads the researched catalog (no synthetic demo data). It also creates the admin account.
5. Open the `onrender.com` address Render shows. Founders sign up at `/signup`.

The Blueprint uses the free plan. On that plan the app sleeps when unused, uploaded files are lost on restart, and the free database is deleted after 30 days. `render.yaml` marks the lines to change for the paid setup, about USD 13 a month. Render generates the keys; never change `DATA_ENCRYPTION_KEY` after launch.

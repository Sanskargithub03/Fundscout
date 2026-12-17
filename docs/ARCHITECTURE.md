# Architecture and key decisions

## As built (MVP)

```
Browser (server-rendered HTML, no JavaScript, strict CSP)
   │  HTTPS
Express web app  ──── PostgreSQL 16 (all data, FTS search, job queue, sessions, audit log)
   │                     ▲
   │                     │ SKIP LOCKED job claims
Worker process  ─────────┘   scheduler + connectors (manual / http_page / rss) + reminders + match refresh
   │
Encrypted object store (local disk, AES-256-GCM; S3 interface point)
```

| Decision | Why | Reversible? |
|---|---|---|
| TypeScript + Express, server-rendered HTML | One language, fast to build, accessible by default, no client-side attack surface (`script-src 'none'`) | Yes. Routes are thin; a React/Next front end can call the same domain modules later |
| PostgreSQL for everything (including queue) | One managed service; FTS covers search at MVP scale; `FOR UPDATE SKIP LOCKED` gives a reliable queue | Swap queue to SQS and search to OpenSearch when volume demands |
| Plain SQL migrations (`migrations/*.sql`) | Reviewable, no ORM lock-in | Yes |
| Separate worker process | PRD: slow ingestion must not block user requests | — |
| Local auth + TOTP | No external dependency in the MVP | Replace with Cognito/Auth0; `lib/auth.ts` is the only place sessions are read |
| Rule-based extraction by default; LLM optional behind consent | No cost or data leaving the server by default; LLM output is grounded by excerpt-matching | Yes (env flag) |
| Fit vs eligibility as separate pure functions (`src/domain/matching.ts`) | Testable, explainable, versioned (`fit-v1`) | Weights per workspace |
| Facts are append-only with `superseded_at` | Keeps the history of changing values like revenue | — |
| Submission snapshots and audit log protected by DB triggers | Tamper resistance that doesn't depend on app code | — |

### Module map

* `src/domain/matching.ts`: fit factors, criteria evaluation, eligibility summary, ranking policy
* `src/domain/deadlines.ts`: deadline display rules and freshness
* `src/domain/deckGuidance.ts`: deck vs requirements comparison
* `src/domain/extract/*`: deck/PDF/PPTX text, QR, OCR, rule-based and optional AI proposals
* `src/lib/safeFetch.ts`: SSRF-safe fetcher (protocol/port/credential checks, DNS pinning to vetted public IPs, redirect re-validation, https→http refusal, size and time caps, robots.txt)
* `src/lib/auth.ts`: sessions, CSRF, staff MFA gate, `workspaceAccess(minRole)` (re-checked against the DB on every request), support-grant access
* `src/connectors/index.ts`: add a connector by implementing `run(source)`; it never publishes directly, it only creates review items
* `src/jobs.ts`: source checks, freshness sweep, near-deadline recheck, reminders, change alerts, match refresh, retries with backoff and dead-lettering

### Ingestion pipeline mapping (PRD §19)

1. Scheduler → `schedule()` creates idempotent `source_check` jobs for due active sources
2. Fetcher → `safeFetch` + `robotsAllows`
3. Normalise + hash → `htmlToText`, SHA-256 of the monitored region; snapshot encrypted in storage
4. Extraction → `proposeOpportunity` (or AI) with excerpts
5. Normalise rules → curator form enforces codes, ISO dates and currency
6. Dedup → `/admin/duplicates`, merge keeps all `opportunity_sources`
7. Review → `review_items` queue; records start `needs_review`
8. Publish → curator sets `published`; versions recorded
9. Matching → `refresh_matches` job
10. Notifications → `notify()` honours per-user preferences

## Proposed AWS reference deployment (production)

* **Region:** ap-south-1 (Mumbai), with ap-south-2 (Hyderabad) for backups/DR, subject to a residency review.
* **Edge:** CloudFront + AWS WAF (managed rule sets, rate limiting) → ALB.
* **Compute:** ECS Fargate with two services from the same image: `web` (autoscaled) and `worker` (separate scaling). Private subnets, egress through NAT. Run the worker's fetches through an egress proxy with an allow-list per active source as a second SSRF layer.
* **Auth:** Amazon Cognito (MFA enforced for staff groups), or keep the built-in auth with MFA.
* **Data:** RDS PostgreSQL (Multi-AZ, encrypted with KMS, automated backups and PITR, tested restores). Enable row-level security keyed on `app.workspace_id` as defence in depth.
* **Files:** S3, private bucket, Block Public Access, SSE-KMS, versioning, lifecycle rules matching the retention policy, presigned GETs of 5 minutes or less. Implement `ObjectStore` in `src/lib/storage.ts`.
* **Queue:** keep the Postgres queue until volume grows, then SQS with a DLQ. Use EventBridge Scheduler for cron.
* **Scanning:** ClamAV sidecar or a GuardDuty Malware Protection for S3 workflow.
* **Email:** Amazon SES (verified domain, DKIM/SPF/DMARC).
* **Secrets:** Secrets Manager + KMS. No secrets in images or source.
* **Observability:** CloudWatch logs (path IDs scrubbed, no bodies), metrics and alarms for job failures, source error rates and 5xx. Export the audit log to an S3 Object Lock bucket.
* **CI/CD:** GitHub Actions running typecheck, tests (with a Postgres service), `npm audit` and image scanning, then deploy with migrations as a one-off task. Separate dev, staging and prod accounts, with synthetic data only outside prod.

**Alternatives:** GCP (Cloud Run + Cloud SQL + GCS, Mumbai region) has similar cost and lower ops overhead for small teams. Supabase/Render is fastest to pilot but offers weaker control over residency and network egress.

Rough pilot cost on AWS (1–20 startups, guesses; check the AWS pricing calculator): RDS db.t4g.small Multi-AZ ≈ $60/mo, two small Fargate tasks ≈ $30–40, NAT ≈ $35, ALB ≈ $20, CloudFront/WAF ≈ $10–20, S3/SES/logs < $10. That's roughly $170–200/mo before any LLM usage.

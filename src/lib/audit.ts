import { q, Q, pool } from '../db.js';

/** Record an audit event. Never put document contents, financial values, or secrets in metadata. */
export async function audit(
  e: { actor?: string | null; workspace?: string | null; action: string; objectType?: string; objectId?: string; ip?: string; meta?: Record<string, unknown> },
  client: Q = pool,
) {
  await q(
    `INSERT INTO audit_events (actor_user_id, workspace_id, action, object_type, object_id, ip, metadata) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [e.actor ?? null, e.workspace ?? null, e.action, e.objectType ?? null, e.objectId ?? null, e.ip ?? null, e.meta ?? {}],
    client,
  );
}

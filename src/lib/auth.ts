import type { Request, Response, NextFunction } from 'express';
import { one } from '../db.js';
import { config } from '../config.js';
import { HttpError, uuidOk, P } from './http.js';
import { audit } from './audit.js';
import { randomToken } from './crypto.js';

export type Role = 'owner' | 'fundraiser' | 'viewer';
const RANK: Record<Role, number> = { viewer: 1, fundraiser: 2, owner: 3 };

export type CurrentUser = { id: string; email: string; display_name: string; platform_role: 'user' | 'curator' | 'platform_admin'; mfa_enabled: boolean };
export type WsContext = { id: string; name: string; role: Role; viaSupportGrant: boolean };

declare global {
  namespace Express {
    interface Request { user?: CurrentUser; ws?: WsContext; csrfToken?: string }
  }
}

export async function loadUser(req: Request, _res: Response, next: NextFunction) {
  const s = req.session as any;
  if (!s.csrf) s.csrf = randomToken(24);
  req.csrfToken = s.csrf;
  if (s.userId) {
    const u = await one<CurrentUser & { status: string }>(`SELECT id, email, display_name, platform_role, mfa_enabled, status FROM users WHERE id=$1`, [s.userId]);
    if (u && u.status === 'active') req.user = u;
    else delete s.userId;
  }
  next();
}

export function requireLogin(req: Request, res: Response, next: NextFunction) {
  if (!req.user) return res.redirect('/login');
  next();
}

/** Every state-changing request must carry the per-session CSRF token. */
export function csrf(req: Request, _res: Response, next: NextFunction) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  const t = (req.body && req.body._csrf) || req.get('x-csrf-token');
  if (!t || t !== (req.session as any).csrf) return next(new HttpError(403, 'Your session expired or the form was out of date. Please go back, reload and try again.'));
  next();
}

export function needsMfa(u: CurrentUser) {
  return config.requireAdminMfa && u.platform_role !== 'user';
}

/** Staff routes: curator or platform admin, with MFA verified in this session. */
export function requireStaff(...roles: CurrentUser['platform_role'][]) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!req.user) return res.redirect('/login');
    if (!roles.includes(req.user.platform_role)) return next(new HttpError(403, 'You do not have access to this area.'));
    if (needsMfa(req.user) && !(req.session as any).mfaPassed) return res.redirect(req.user.mfa_enabled ? '/mfa/verify' : '/mfa/setup');
    next();
  };
}

/**
 * Workspace authorisation, enforced server-side on every request under /w/:ws.
 * Membership is re-read from the database each time; nothing is trusted from the client or cached in the session.
 */
export function workspaceAccess(min: Role) {
  return async (req: Request, _res: Response, next: NextFunction) => {
    try {
      if (!req.user) throw new HttpError(401, 'Please sign in.');
      const wsId = P(req).ws;
      if (!uuidOk(wsId)) throw new HttpError(404, 'Workspace not found.');
      const m = await one<{ role: Role; name: string }>(
        `SELECT m.role, coalesce(w.trading_name, w.legal_name) AS name FROM memberships m JOIN workspaces w ON w.id=m.workspace_id
         WHERE m.workspace_id=$1 AND m.user_id=$2 AND m.status='active' AND w.deletion_requested_at IS NULL`, [wsId, req.user.id]);
      if (m) {
        if (RANK[m.role] < RANK[min]) throw new HttpError(403, 'Your role in this workspace does not allow this action.');
        req.ws = { id: wsId, name: m.name, role: m.role, viaSupportGrant: false };
        return next();
      }
      // Exceptional support access: only platform admins, only with an unexpired owner-granted grant, read-only, always audited.
      if (req.user.platform_role === 'platform_admin' && (req.session as any).mfaPassed && min === 'viewer' && req.method === 'GET') {
        const g = await one<{ id: string; name: string }>(
          `SELECT g.id, coalesce(w.trading_name, w.legal_name) AS name FROM support_access_grants g JOIN workspaces w ON w.id=g.workspace_id
           WHERE g.workspace_id=$1 AND g.admin_user_id=$2 AND g.revoked_at IS NULL AND g.expires_at > now()`, [wsId, req.user.id]);
        if (g) {
          await audit({ actor: req.user.id, workspace: wsId, action: 'support_access.read', objectType: 'path', objectId: req.path.slice(0, 200), ip: req.ip, meta: { grant: g.id } });
          req.ws = { id: wsId, name: g.name, role: 'viewer', viaSupportGrant: true };
          return next();
        }
      }
      throw new HttpError(404, 'Workspace not found.'); // do not reveal existence
    } catch (e) { next(e); }
  };
}

export const can = (ws: WsContext | undefined, min: Role) => !!ws && RANK[ws.role] >= RANK[min];

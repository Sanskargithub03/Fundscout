import type { Request, Response, NextFunction, RequestHandler } from 'express';

export class HttpError extends Error {
  constructor(public status: number, public publicMessage: string) { super(publicMessage); }
}

export const ah = (fn: (req: Request, res: Response, next: NextFunction) => Promise<unknown>): RequestHandler =>
  (req, res, next) => { fn(req, res, next).catch(next); };

export function flash(req: Request, kind: 'success' | 'error' | 'info', text: string) {
  (req.session as any).flash = [...((req.session as any).flash ?? []), { kind, text }];
}
export function takeFlash(req: Request): { kind: string; text: string }[] {
  const f = (req.session as any).flash ?? [];
  (req.session as any).flash = [];
  return f;
}

export const str = (v: unknown, max = 5000): string | null => {
  if (typeof v !== 'string') return null;
  const t = v.trim();
  return t ? t.slice(0, max) : null;
};
export const num = (v: unknown): number | null => {
  if (typeof v !== 'string' || v.trim() === '') return null;
  const n = Number(v.replace(/,/g, ''));
  return Number.isFinite(n) ? n : null;
};
export const list = (v: unknown): string[] => {
  if (Array.isArray(v)) return v.map(String).map((s) => s.trim()).filter(Boolean).slice(0, 50);
  if (typeof v === 'string') return v.split(',').map((s) => s.trim()).filter(Boolean).slice(0, 50);
  return [];
};
export const uuidOk = (s: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);
export const P = (req: { params: unknown }) => req.params as Record<string, string>;

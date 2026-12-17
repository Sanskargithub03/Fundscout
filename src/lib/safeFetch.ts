import http from 'node:http';
import https from 'node:https';
import dns from 'node:dns';
import ipaddr from 'ipaddr.js';
import { config } from '../config.js';

export class FetchBlockedError extends Error {
  constructor(msg: string) { super(msg); this.name = 'FetchBlockedError'; }
}

/** Only public unicast addresses are allowed: blocks loopback, private, link-local (incl. cloud metadata), CGNAT, multicast, reserved. */
export function isPublicAddress(ip: string): boolean {
  if (!ipaddr.isValid(ip)) return false;
  let addr = ipaddr.parse(ip);
  if (addr.kind() === 'ipv6' && (addr as ipaddr.IPv6).isIPv4MappedAddress()) addr = (addr as ipaddr.IPv6).toIPv4Address();
  return addr.range() === 'unicast';
}

export function checkUrl(raw: string): URL {
  let u: URL;
  try { u = new URL(raw); } catch { throw new FetchBlockedError('That is not a valid web address.'); }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new FetchBlockedError('Only http and https links can be checked.');
  if (u.username || u.password) throw new FetchBlockedError('Links containing credentials are not allowed.');
  if (u.port && !['80', '443'].includes(u.port)) throw new FetchBlockedError('Only standard web ports (80/443) are allowed.');
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (ipaddr.isValid(host) && !isPublicAddress(host)) throw new FetchBlockedError('Private or internal network addresses are not allowed.');
  if (/^(localhost|.*\.local|.*\.internal|.*\.localhost)$/i.test(host)) throw new FetchBlockedError('Internal host names are not allowed.');
  return u;
}

/** DNS lookup that refuses non-public results. The socket connects to the checked IP, defeating DNS rebinding. */
const guardedLookup: any = (hostname: string, options: any, cb: any) => {
  dns.lookup(hostname, { all: true }, (err, addrs) => {
    if (err) return cb(err);
    const list = addrs as dns.LookupAddress[];
    const bad = list.find((a) => !isPublicAddress(a.address));
    if (bad || list.length === 0) return cb(new FetchBlockedError('This address resolves to a private or internal network.'));
    if (options?.all) return cb(null, list);
    cb(null, list[0].address, list[0].family);
  });
};

export type FetchResult = { finalUrl: string; status: number; contentType: string; body: Buffer; redirects: string[] };

export async function safeFetch(
  raw: string,
  opts: { maxBytes?: number; timeoutMs?: number; maxRedirects?: number; accept?: RegExp } = {},
): Promise<FetchResult> {
  const maxBytes = opts.maxBytes ?? config.fetchMaxBytes;
  const timeoutMs = opts.timeoutMs ?? config.fetchTimeoutMs;
  const maxRedirects = opts.maxRedirects ?? 5;
  const accept = opts.accept ?? /^(text\/html|text\/plain|application\/xhtml\+xml|application\/(rss|atom)\+xml|application\/xml|text\/xml|application\/json)/i;
  let url = checkUrl(raw);
  const redirects: string[] = [];
  for (let i = 0; i <= maxRedirects; i++) {
    const res = await requestOnce(url, maxBytes, timeoutMs);
    if (res.status >= 300 && res.status < 400 && res.location) {
      const next = new URL(res.location, url);
      if (url.protocol === 'https:' && next.protocol === 'http:') throw new FetchBlockedError('Redirect from https to http was refused.');
      url = checkUrl(next.toString());
      redirects.push(url.toString());
      continue;
    }
    if (res.status >= 200 && res.status < 300 && !accept.test(res.contentType)) {
      throw new FetchBlockedError(`Unsupported content type: ${res.contentType || 'unknown'}.`);
    }
    return { finalUrl: url.toString(), status: res.status, contentType: res.contentType, body: res.body, redirects };
  }
  throw new FetchBlockedError('Too many redirects.');
}

function requestOnce(url: URL, maxBytes: number, timeoutMs: number) {
  return new Promise<{ status: number; contentType: string; body: Buffer; location?: string }>((resolve, reject) => {
    const mod = url.protocol === 'https:' ? https : http;
    const req = mod.request(url, {
      method: 'GET',
      lookup: guardedLookup,
      headers: { 'User-Agent': config.fetchUserAgent, Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.5' },
      timeout: timeoutMs,
    }, (res) => {
      const chunks: Buffer[] = [];
      let size = 0;
      const declared = Number(res.headers['content-length'] ?? 0);
      if (declared > maxBytes) { res.destroy(); return reject(new FetchBlockedError('The page is too large to check.')); }
      res.on('data', (c: Buffer) => {
        size += c.length;
        if (size > maxBytes) { res.destroy(); req.destroy(); reject(new FetchBlockedError('The page is too large to check.')); return; }
        chunks.push(c);
      });
      res.on('end', () => resolve({
        status: res.statusCode ?? 0,
        contentType: String(res.headers['content-type'] ?? ''),
        body: Buffer.concat(chunks),
        location: res.headers.location,
      }));
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new FetchBlockedError('The site took too long to respond.')));
    req.on('error', reject);
    req.end();
  });
}

/** Minimal robots.txt check for our user agent / "*" group. Returns true when fetching the path is allowed. */
export async function robotsAllows(target: string): Promise<boolean> {
  const u = new URL(target);
  let txt = '';
  try {
    const r = await safeFetch(`${u.origin}/robots.txt`, { maxBytes: 200_000, accept: /.*/ });
    if (r.status >= 400) return true; // no robots file
    txt = r.body.toString('utf8');
  } catch (e) {
    if (e instanceof FetchBlockedError) throw e;
    return true;
  }
  return robotsTxtAllows(txt, u.pathname + u.search, 'FundScoutBot');
}

export function robotsTxtAllows(txt: string, path: string, agent: string): boolean {
  const groups: { agents: string[]; rules: { allow: boolean; path: string }[] }[] = [];
  let cur: (typeof groups)[number] | null = null;
  let lastWasAgent = false;
  for (const line of txt.split(/\r?\n/)) {
    const m = line.replace(/#.*/, '').trim().match(/^([a-z-]+)\s*:\s*(.*)$/i);
    if (!m) continue;
    const [, k, v] = m;
    const key = k.toLowerCase();
    if (key === 'user-agent') {
      if (!cur || !lastWasAgent) { cur = { agents: [], rules: [] }; groups.push(cur); }
      cur.agents.push(v.toLowerCase());
      lastWasAgent = true;
    } else if ((key === 'allow' || key === 'disallow') && cur) {
      lastWasAgent = false;
      if (v) cur.rules.push({ allow: key === 'allow', path: v });
    } else lastWasAgent = false;
  }
  const a = agent.toLowerCase();
  const group = groups.find((g) => g.agents.some((x) => x !== '*' && a.includes(x))) ?? groups.find((g) => g.agents.includes('*'));
  if (!group) return true;
  let best: { allow: boolean; len: number } | null = null;
  for (const r of group.rules) {
    const anchored = r.path.endsWith('$');
    const body = (anchored ? r.path.slice(0, -1) : r.path).split('*').map((p) => p.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*');
    const re = new RegExp('^' + body + (anchored ? '$' : ''));
    if (re.test(path) && (!best || r.path.length > best.len || (r.path.length === best.len && r.allow))) best = { allow: r.allow, len: r.path.length };
  }
  return best ? best.allow : true;
}

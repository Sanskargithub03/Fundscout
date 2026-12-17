import request from 'supertest';
import bcrypt from 'bcryptjs';
import JSZip from 'jszip';
import { pool, one, q } from '../src/db.js';
import { migrate } from '../src/migrate.js';
import { createApp } from '../src/server.js';

export async function resetDb() {
  await pool.query(`DROP SCHEMA public CASCADE; CREATE SCHEMA public;`);
  await pool.query(`CREATE EXTENSION IF NOT EXISTS citext; CREATE EXTENSION IF NOT EXISTS pgcrypto;`);
  await migrate(false);
}

const HASH = bcrypt.hashSync('correct-horse-battery', 4);
export async function makeUser(email: string, role = 'user') {
  return (await one<any>(`INSERT INTO users (email, display_name, password_hash, platform_role) VALUES ($1,$2,$3,$4) RETURNING id`, [email, email.split('@')[0], HASH, role])).id as string;
}
export async function makeWorkspace(ownerId: string, name: string) {
  const id = (await one<any>(`INSERT INTO workspaces (legal_name) VALUES ($1) RETURNING id`, [name])).id as string;
  await q(`INSERT INTO memberships (workspace_id, user_id, role) VALUES ($1,$2,'owner')`, [id, ownerId]);
  await q(`INSERT INTO startup_profiles (workspace_id) VALUES ($1)`, [id]);
  await q(`INSERT INTO funding_preferences (workspace_id) VALUES ($1)`, [id]);
  return id;
}
export async function addMember(ws: string, user: string, role: string) {
  await q(`INSERT INTO memberships (workspace_id, user_id, role) VALUES ($1,$2,$3)`, [ws, user, role]);
}

export const app = createApp();

/** A logged-in agent that tracks its CSRF token. */
export async function login(email: string) {
  const agent = request.agent(app);
  const page = await agent.get('/login');
  const csrf = /name="_csrf" value="([^"]+)"/.exec(page.text)![1];
  const r = await agent.post('/login').type('form').send({ _csrf: csrf, email, password: 'correct-horse-battery' });
  if (r.status !== 302) throw new Error('login failed');
  const p2 = await agent.get('/account');
  const token = /name="_csrf" value="([^"]+)"/.exec(p2.text)![1];
  return { agent, csrf: token };
}

export async function pptx(slides: string[]) {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<?xml version="1.0"?><Types/>');
  slides.forEach((s, i) => zip.file(`ppt/slides/slide${i + 1}.xml`, `<p:sld><a:t>${s.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</a:t></p:sld>`));
  return zip.generateAsync({ type: 'nodebuffer' });
}

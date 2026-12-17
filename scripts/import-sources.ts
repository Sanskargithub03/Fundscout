/**
 * Import a user-supplied list of funding sources (xlsx) into catalog_imports as UNVERIFIED research leads.
 * Usage: npx tsx scripts/import-sources.ts <file.xlsx> [batch-name]
 * Expected header (first sheet): No. | Name | Type | Stage / focus | Base | What they offer / how to approach
 * Every original column is kept in original_row. Re-running with the same batch name updates the original columns
 * but never touches verification fields.
 */
import ExcelJS from 'exceljs';
import path from 'node:path';
import { pool, q } from '../src/db.js';
import { migrate } from '../src/migrate.js';

export const TYPE_MAP: Record<string, string> = {
  'govt grant / scheme': 'government', 'govt organisation': 'government', 'state govt': 'government',
  'incubator / accelerator': 'incubator_accelerator', 'vc firm': 'vc', 'corporate vc': 'corporate', 'micro vc / seed fund': 'micro_vc',
  'angel network': 'angel_network', 'angel investor': 'angel_individual', 'family office / group': 'family_office', 'venture debt': 'venture_debt',
};

async function main() {
  const file = process.argv[2];
  if (!file) throw new Error('Usage: import-sources.ts <file.xlsx> [batch]');
  const batch = process.argv[3] ?? `${path.basename(file)}`;
  await migrate(false);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(file);
  const ws = wb.worksheets[0];
  const header = (ws.getRow(1).values as any[]).slice(1).map((v) => String(v ?? '').trim());
  const col = (re: RegExp) => header.findIndex((h) => re.test(h));
  const idx = { no: col(/^no/i), name: col(/^name/i), type: col(/^type/i), stage: col(/stage|focus/i), base: col(/^base|location|city/i), notes: col(/offer|approach|notes/i) };
  if (idx.name < 0) throw new Error(`No "Name" column found. Header: ${header.join(' | ')}`);
  let n = 0, skipped = 0;
  for (let r = 2; r <= ws.rowCount; r++) {
    const vals = (ws.getRow(r).values as any[]).slice(1).map((v) => (v === null || v === undefined ? null : typeof v === 'object' && 'text' in v ? String(v.text) : String(v).trim()));
    const name = vals[idx.name];
    if (!name) { skipped++; continue; }
    const original = Object.fromEntries(header.map((h, i) => [h || `col${i + 1}`, vals[i] ?? null]));
    const type = idx.type >= 0 ? vals[idx.type] : null;
    const cat = TYPE_MAP[(type ?? '').toLowerCase()] ?? 'other';
    const rowNo = idx.no >= 0 && vals[idx.no] && /^\d+$/.test(vals[idx.no]!) ? Number(vals[idx.no]) : r - 1;
    const individual = cat === 'angel_individual';
    await q(`INSERT INTO catalog_imports (batch, row_no, name, original_type, original_stage_focus, original_base, original_notes, original_row, mapped_category, status, evidence_note)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
      ON CONFLICT (batch, row_no) DO UPDATE SET name=$3, original_type=$4, original_stage_focus=$5, original_base=$6, original_notes=$7, original_row=$8, mapped_category=$9`,
      [batch, rowNo, name, type, idx.stage >= 0 ? vals[idx.stage] : null, idx.base >= 0 ? vals[idx.base] : null, idx.notes >= 0 ? vals[idx.notes] : null, original, cat,
       individual ? 'excluded' : 'unverified', individual ? 'Individual person. FundScout does not research or profile individuals; kept only as your note. Add their fund or firm as an organisation instead if relevant.' : null]);
    n++;
  }
  console.log(`Imported ${n} rows into batch "${batch}" (${skipped} empty rows skipped). All rows are unverified.`);
}
main().then(() => pool.end()).catch((e) => { console.error(e.message); process.exit(1); });

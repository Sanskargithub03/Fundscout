import { schedule, runOne } from './jobs.js';
import { migrate } from './migrate.js';

/**
 * Background job loop (scheduled source checks, re-scoring, reminders). Runs as its own process by default so slow
 * source checks never block user requests. On small hosts it can run inside the web process instead
 * (RUN_WORKER_IN_WEB=true), which avoids paying for a second service.
 */
export async function runWorkerLoop() {
  console.log('FundScout worker started');
  let lastTick = 0;
  for (;;) {
    if (Date.now() - lastTick > 60_000) { await schedule().catch((e) => console.error('schedule error', e.message)); lastTick = Date.now(); }
    const did = await runOne().catch((e) => { console.error('job error', e.message); return false; });
    if (!did) await new Promise((r) => setTimeout(r, 2000));
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  migrate(false).then(runWorkerLoop).catch((e) => { console.error(e.message); process.exit(1); });
}

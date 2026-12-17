import { schedule, runOne } from './jobs.js';
import { migrate } from './migrate.js';

// The worker runs separately from the web server so slow source checks never block user requests.
async function main() {
  await migrate(false);
  console.log('FundScout worker started');
  let lastTick = 0;
  for (;;) {
    if (Date.now() - lastTick > 60_000) { await schedule().catch((e) => console.error('schedule error', e.message)); lastTick = Date.now(); }
    const did = await runOne().catch((e) => { console.error('job error', e.message); return false; });
    if (!did) await new Promise((r) => setTimeout(r, 2000));
  }
}
main();

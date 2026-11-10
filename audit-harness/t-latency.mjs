// Sample /api/search + /api/health latency every ~1s for ~2 min to catch
// periodic stalls (watcher scan cycle runs every ~30s).
const times = [];
const N = 110;
for (let i = 0; i < N; i += 1) {
  const t0 = Date.now();
  let searchMs = -1;
  let healthMs = -1;
  try {
    const h0 = Date.now();
    await fetch('http://localhost:8010/api/health');
    healthMs = Date.now() - h0;
  } catch { /* ignore */ }
  try {
    const s0 = Date.now();
    const res = await fetch('http://localhost:8010/api/search', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ query: 'react' }),
    });
    await res.text();
    searchMs = Date.now() - s0;
  } catch { /* ignore */ }
  times.push({ t: i, healthMs, searchMs });
  await new Promise((r) => setTimeout(r, 150));
}
const slow = times.filter((x) => x.searchMs > 1200);
console.log('samples:', times.length);
console.log('slow searches (>1.2s):', JSON.stringify(slow));
console.log('search ms min/avg/max:', Math.min(...times.map((x) => x.searchMs)), Math.round(times.reduce((a, b) => a + b.searchMs, 0) / times.length), Math.max(...times.map((x) => x.searchMs)));
console.log('health ms min/avg/max:', Math.min(...times.map((x) => x.healthMs)), Math.round(times.reduce((a, b) => a + b.healthMs, 0) / times.length), Math.max(...times.map((x) => x.healthMs)));
// print a compact timeline of any sample above 600ms
console.log('>600ms timeline:', JSON.stringify(times.filter((x) => x.searchMs > 600 || x.healthMs > 600).map((x) => ({ t: `${x.t}s`, h: x.healthMs, s: x.searchMs }))));

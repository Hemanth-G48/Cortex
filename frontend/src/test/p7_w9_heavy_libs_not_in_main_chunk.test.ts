// @vitest-environment node
import { describe, it, expect } from 'vitest';

// PERF-1: recharts, jspdf (and html2canvas), sigma and graphology are used by lazy
// routes only. None of them may sit in the entry chunk or in a chunk the entry
// imports statically, or every page pays for them on first paint.
const HEAVY = ['/node_modules/recharts/', '/node_modules/jspdf/', '/node_modules/html2canvas/', '/node_modules/sigma/', '/node_modules/graphology'];

// The app tsconfig has no Node types and the other Node-only tests rely on that, so load
// vite by a variable specifier (static `import 'vite'` would pull Node types into tsc).
type Chunk = { type: string; fileName: string; isEntry: boolean; imports: string[]; moduleIds: string[] };
const viteId: string = 'vite';

describe('PERF-1 initial JS', () => {
  it('p7_heavy_libs_not_in_main_chunk', async () => {
    const { build } = (await import(/* @vite-ignore */ viteId)) as { build: (c: object) => Promise<unknown> };
    const result = (await build({
      root: new URL('../..', import.meta.url).pathname,
      mode: 'production',
      logLevel: 'silent',
      build: { write: false },
    })) as { output: Chunk[] } | { output: Chunk[] }[];
    const outputs = (Array.isArray(result) ? result : [result]).flatMap((r) => r.output);
    const chunks = new Map(outputs.filter((o) => o.type === 'chunk').map((o) => [o.fileName, o]));
    const entry = [...chunks.values()].find((c) => c.isEntry)!;
    const initial = new Set<string>();
    const walk = (name: string) => {
      if (initial.has(name)) return;
      initial.add(name);
      chunks.get(name)?.imports.forEach(walk);
    };
    walk(entry.fileName);

    const offenders = [...initial].flatMap((name) =>
      (chunks.get(name)?.moduleIds ?? []).filter((id) => HEAVY.some((h) => id.includes(h))).map((id) => `${name}: ${id}`),
    );
    expect(offenders.slice(0, 5)).toEqual([]);
  }, 120_000);
});

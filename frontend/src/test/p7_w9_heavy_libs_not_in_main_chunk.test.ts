// @vitest-environment node
import { describe, it, expect } from 'vitest';
import path from 'node:path';
import { build } from 'vite';

// PERF-1: recharts, jspdf (and html2canvas), sigma and graphology are used by lazy
// routes only. None of them may sit in the entry chunk or in a chunk the entry
// imports statically, or every page pays for them on first paint.
const HEAVY = ['/node_modules/recharts/', '/node_modules/jspdf/', '/node_modules/html2canvas/', '/node_modules/sigma/', '/node_modules/graphology'];

describe('PERF-1 initial JS', () => {
  it('p7_heavy_libs_not_in_main_chunk', async () => {
    const result = await build({
      root: path.resolve(__dirname, '../..'),
      mode: 'production',
      logLevel: 'silent',
      build: { write: false },
    });
    const outputs = (Array.isArray(result) ? result : [result]).flatMap((r) => ('output' in r ? r.output : []));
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

import { describe, expect, it } from 'vitest';
import { limitRows, RowCollector } from '../src/database/result-limits.js';

const rows = (n: number) => Array.from({ length: n }, (_, i) => ({ id: i, v: 'x'.repeat(20) }));

describe('limitRows', () => {
  it('returns everything when within limits', () => {
    expect(limitRows(rows(3), 10, 10_000)).toEqual({ rows: rows(3), truncated: false });
  });

  it('is not truncated when exactly maxRows', () => {
    expect(limitRows(rows(5), 5, 10_000).truncated).toBe(false);
  });

  it('truncates when the fetch contains more than maxRows', () => {
    const r = limitRows(rows(6), 5, 10_000);
    expect(r.rows).toHaveLength(5);
    expect(r.truncated).toBe(true);
  });

  it('enforces the byte cap and flags truncation', () => {
    const r = limitRows(rows(100), 100, 200);
    expect(r.truncated).toBe(true);
    expect(r.rows.length).toBeGreaterThan(0);
    expect(Buffer.byteLength(JSON.stringify(r.rows), 'utf8')).toBeLessThanOrEqual(200);
  });

  it('returns no rows when a single row exceeds the byte cap', () => {
    const r = limitRows(rows(2), 10, 10);
    expect(r).toEqual({ rows: [], truncated: true });
  });
});

describe('RowCollector', () => {
  const collect = (input: Record<string, unknown>[], maxRows: number, maxBytes: number) => {
    const collector = new RowCollector(maxRows, maxBytes);
    for (const row of input) {
      if (collector.add(row)) break;
    }
    return { rows: collector.rows, truncated: collector.truncated };
  };

  it('stops at the first row over the limit and reports truncation', () => {
    expect(collect(rows(6), 5, 10_000)).toEqual({ rows: rows(5), truncated: true });
    expect(collect(rows(5), 5, 10_000)).toEqual({ rows: rows(5), truncated: false });
  });

  it('tells the reader to stop only when the result is full', () => {
    const collector = new RowCollector(2, 10_000);
    expect(collector.add({ a: 1 })).toBe(false);
    expect(collector.add({ a: 2 })).toBe(false);
    expect(collector.add({ a: 3 })).toBe(true);
    expect(collector.rows).toHaveLength(2);
  });

  it('gives the same answer as limitRows for any limits', () => {
    for (const total of [0, 1, 4, 5, 6, 40]) {
      for (const maxRows of [1, 5, 10]) {
        for (const maxBytes of [2, 10, 100, 250, 10_000]) {
          const input = rows(total);
          // limitRows is given one extra row, as the adapters did before streaming.
          const expected = limitRows(input.slice(0, maxRows + 1), maxRows, maxBytes);
          expect(collect(input, maxRows, maxBytes), `${total}/${maxRows}/${maxBytes}`).toEqual(expected);
        }
      }
    }
  });
});

import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { JsonlAuditLog, createAuditContext } from '../src/audit/audit-log.js';
import { executeTool } from '../src/core/tools/registry.js';
import { MySqlAdapter } from '../src/database/mysql/adapter.js';

/** Runs only when TEST_MYSQL_HOST is set, like the adapter integration tests. */
const host = process.env.TEST_MYSQL_HOST;
const describeDb = host ? describe : describe.skip;

describeDb('audit log against a real MySQL or MariaDB server', () => {
  it('records the row count and the database error of real queries', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dbask-audit-'));
    const adapter = new MySqlAdapter({
      host: host ?? '',
      port: Number(process.env.TEST_MYSQL_PORT ?? 3306),
      database: process.env.TEST_MYSQL_DATABASE ?? '',
      user: process.env.TEST_MYSQL_USER ?? '',
      password: process.env.TEST_MYSQL_PASSWORD ?? '',
    });
    const log = await JsonlAuditLog.open(join(dir, 'audit.jsonl'));
    const context = {
      database: adapter,
      safety: { readOnly: true, maxRows: 3, queryTimeoutMs: 10_000, maxResultBytes: 1_048_576 },
      audit: createAuditContext(log, 'sdk'),
    };

    try {
      await executeTool('execute_query', { sql: 'SELECT seq FROM (SELECT 1 AS seq UNION ALL SELECT 2 UNION ALL SELECT 3 UNION ALL SELECT 4) t' }, context);
      await executeTool('execute_query', { sql: 'SELECT nope FROM definitely_missing_table' }, context);
      await log.close();

      const ends = (await readFile(join(dir, 'audit.jsonl'), 'utf8'))
        .trim().split('\n').map((line) => JSON.parse(line)).filter((e) => e.type === 'tool_end');
      expect(ends[0]).toMatchObject({ outcome: 'ok', row_count: 3, truncated: true });
      expect(ends[1]).toMatchObject({ outcome: 'error', reason: 'database' });
      expect(ends[1].error).toMatch(/definitely_missing_table/);
    } finally {
      await adapter.close();
      await rm(dir, { recursive: true, force: true });
    }
  });
});

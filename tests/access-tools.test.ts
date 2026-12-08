import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { describe, expect, it, vi } from 'vitest';
import { executeTool } from '../src/core/tools/registry.js';
import { createDbaskMcpServer } from '../src/mcp/server.js';
import { AccessPolicy } from '../src/safety/access-policy.js';
import type { DatabaseAdapter, SqlSafetyPolicy, TableSchema, ToolContext } from '../src/core/types/index.js';

const safety: SqlSafetyPolicy = { readOnly: true, maxRows: 10, queryTimeoutMs: 1000, maxResultBytes: 10_000 };

const columns: Record<string, string[]> = {
  users: ['id', 'name', 'email'],
  orders: ['id', 'user_id', 'total'],
  audit_log: ['id', 'action'],
};

function database(): DatabaseAdapter {
  return {
    dialect: 'mysql',
    listTables: vi.fn(async () => Object.keys(columns).map((name) => ({ name, kind: 'table' as const }))),
    describeTable: vi.fn(async (name: string) => ({
      table: { name, kind: 'table' },
      columns: (columns[name] ?? []).map((column) => ({ name: column, dataType: 'text', nullable: true })),
    }) as TableSchema),
    getRelationships: vi.fn(async () => [
      { table: 'orders', column: 'user_id', referencedTable: 'users', referencedColumn: 'id' },
      { table: 'audit_log', column: 'id', referencedTable: 'users', referencedColumn: 'id' },
    ]),
    executeQuery: vi.fn(async () => ({ rows: [{ n: 1 }], rowCount: 1, executionTimeMs: 1, truncated: false })),
    explainQuery: vi.fn(async (sql: string) => ({ sql, plan: [] })),
  } as DatabaseAdapter;
}

function context(policy: AccessPolicy, db = database()): ToolContext {
  return { database: db, safety, accessPolicy: policy };
}

const policy = AccessPolicy.compile({ deny: ['audit_log', 'users.email'] });

describe('tools with an access policy', () => {
  it('list_tables leaves out hidden tables', async () => {
    const result = await executeTool('list_tables', {}, context(policy));
    expect((result.data as Array<{ name: string }>).map((t) => t.name)).toEqual(['users', 'orders']);
  });

  it('describe_table and describe_tables leave out hidden columns', async () => {
    const one = await executeTool('describe_table', { table: 'users' }, context(policy));
    expect((one.data as TableSchema).columns.map((c) => c.name)).toEqual(['id', 'name']);

    const many = await executeTool('describe_tables', { tables: ['users', 'orders'] }, context(policy));
    expect((many.data as TableSchema[]).map((s) => s.columns.map((c) => c.name))).toEqual([
      ['id', 'name'],
      ['id', 'user_id', 'total'],
    ]);
  });

  it('says plainly that a hidden table is hidden, without touching the database', async () => {
    const db = database();
    const result = await executeTool('describe_table', { table: 'audit_log' }, context(policy, db));

    expect(result.success).toBe(false);
    expect(result.error).toContain('Table "audit_log" is hidden by the access policy');
    expect(result.error).toContain('tell the user that this data is restricted');
    expect(db.describeTable).not.toHaveBeenCalled();

    const many = await executeTool('describe_tables', { tables: ['users', 'audit_log'] }, context(policy, db));
    expect(many.success).toBe(false);
    expect(many.error).toContain('is hidden by the access policy');
  });

  it('get_relationships leaves out links to hidden tables', async () => {
    const all = await executeTool('get_relationships', {}, context(policy));
    expect(all.data).toEqual([{ table: 'orders', column: 'user_id', referencedTable: 'users', referencedColumn: 'id' }]);

    const hidden = await executeTool('get_relationships', { table: 'audit_log' }, context(policy));
    expect(hidden.success).toBe(false);
    expect(hidden.error).toContain('is hidden by the access policy');
  });

  it('execute_query and explain_query refuse hidden data before the database sees it', async () => {
    const db = database();
    const ctx = context(policy, db);

    for (const sql of ['SELECT email FROM users', 'SELECT * FROM users', 'SELECT * FROM audit_log']) {
      const run = await executeTool('execute_query', { sql }, ctx);
      expect(run.success, sql).toBe(false);
      expect(run.executionAttempted, sql).toBe(false);
      expect(run.error, sql).toMatch(/hidden by the access policy|blocked by the access policy/);

      const explain = await executeTool('explain_query', { sql }, ctx);
      expect(explain.success, sql).toBe(false);
    }
    expect(db.executeQuery).not.toHaveBeenCalled();
    expect(db.explainQuery).not.toHaveBeenCalled();

    const ok = await executeTool('execute_query', { sql: 'SELECT id, name FROM users' }, ctx);
    expect(ok.success).toBe(true);
    expect(db.executeQuery).toHaveBeenCalledTimes(1);
  });

  it('changes nothing without a policy', async () => {
    const db = database();
    const ctx: ToolContext = { database: db, safety };

    const result = await executeTool('execute_query', { sql: 'SELECT * FROM users' }, ctx);
    expect(result.success).toBe(true);
    expect(((await executeTool('list_tables', {}, ctx)).data as unknown[]).length).toBe(3);
  });
});

describe('MCP server with an access policy', () => {
  it('applies the policy to every tool', async () => {
    const server = createDbaskMcpServer({ database: database(), safety, accessPolicy: policy, version: '0.0.0-test' });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'test', version: '1.0.0' });
    await Promise.all([server.connect(serverSide), client.connect(clientSide)]);

    const text = (result: Awaited<ReturnType<Client['callTool']>>): string =>
      (result.content as Array<{ text?: string }>).map((part) => part.text ?? '').join('');

    const tables = await client.callTool({ name: 'list_tables', arguments: {} });
    expect(text(tables)).not.toContain('audit_log');

    const query = await client.callTool({ name: 'execute_query', arguments: { sql: 'SELECT email FROM users' } });
    expect(query.isError).toBe(true);
    expect(text(query)).toContain('users.email');

    await client.close();
  });
});

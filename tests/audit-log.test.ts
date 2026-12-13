import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Agent } from '../src/core/agent/agent.js';
import {
  AuditLogError,
  JsonlAuditLog,
  createAuditContext,
  type AuditEvent,
  type AuditSink,
} from '../src/audit/audit-log.js';
import { AccessPolicy } from '../src/safety/access-policy.js';
import { executeTool } from '../src/core/tools/registry.js';
import type { DatabaseAdapter, ModelResponse, ToolContext } from '../src/core/types/index.js';

class MemorySink implements AuditSink {
  events: AuditEvent[] = [];
  failFrom = Infinity;
  async record(event: AuditEvent): Promise<void> {
    if (this.events.length >= this.failFrom) throw new AuditLogError('Cannot write the audit log memory: disk full');
    this.events.push(event);
  }
}

function database(overrides: Partial<DatabaseAdapter> = {}): DatabaseAdapter {
  return {
    dialect: 'mysql',
    async listTables() { return [{ name: 'orders', kind: 'table' as const }]; },
    async describeTable(name: string) {
      return { table: { name, kind: 'table' as const }, columns: [{ name: 'id', dataType: 'int', nullable: false, defaultValue: null, isPrimaryKey: true, isAutoIncrement: false }] };
    },
    async getRelationships() { return []; },
    async executeQuery() { return { rows: [{ n: 1 }, { n: 2 }], rowCount: 2, executionTimeMs: 1, truncated: true }; },
    async explainQuery(sql: string) { return { sql, plan: [] }; },
    ...overrides,
  } as DatabaseAdapter;
}

function context(sink: AuditSink, db = database(), extra: Partial<ToolContext> = {}): ToolContext {
  return {
    database: db,
    safety: { readOnly: true, maxRows: 500, queryTimeoutMs: 10_000, maxResultBytes: 1_048_576 },
    audit: createAuditContext(sink, 'sdk'),
    ...extra,
  };
}

const dirs: string[] = [];
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'dbask-audit-'));
  dirs.push(dir);
  return dir;
}
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('JsonlAuditLog', () => {
  const event = (n: number): AuditEvent => ({
    v: 1, ts: new Date().toISOString(), session: 's_1', interface: 'cli', type: 'question', question: `q${n}`,
  });

  it('writes one JSON object per line, in call order, even when calls overlap', async () => {
    const path = join(await tempDir(), 'audit.jsonl');
    const log = await JsonlAuditLog.open(path);

    await Promise.all([1, 2, 3, 4, 5].map((n) => log.record(event(n))));
    await log.close();

    const lines = (await readFile(path, 'utf8')).trim().split('\n').map((line) => JSON.parse(line));
    expect(lines.map((line) => line.question)).toEqual(['q1', 'q2', 'q3', 'q4', 'q5']);
  });

  it('appends to an existing file and creates it private', async () => {
    const path = join(await tempDir(), 'audit.jsonl');
    const first = await JsonlAuditLog.open(path);
    await first.record(event(1));
    await first.close();
    const second = await JsonlAuditLog.open(path);
    await second.record(event(2));
    await second.close();

    expect((await readFile(path, 'utf8')).trim().split('\n')).toHaveLength(2);
    if (process.platform !== 'win32') expect((await stat(path)).mode & 0o777).toBe(0o600);
  });

  it('fails at open when the path cannot be written', async () => {
    const dir = await tempDir();
    await expect(JsonlAuditLog.open(join(dir, 'missing', 'audit.jsonl'))).rejects.toThrow(/Cannot write the audit log/);
    await expect(JsonlAuditLog.open(dir)).rejects.toBeInstanceOf(AuditLogError);
  });

  it.skipIf(!existsSync('/dev/full') || process.platform !== 'linux')('rejects when the disk is full', async () => {
    const log = await JsonlAuditLog.open('/dev/full');
    await expect(log.record(event(1))).rejects.toThrow(/no space left on device/i);
    await log.close();
  });

  it('refuses writes after close', async () => {
    const log = await JsonlAuditLog.open(join(await tempDir(), 'audit.jsonl'));
    await log.close();
    await expect(log.record(event(1))).rejects.toBeInstanceOf(AuditLogError);
  });
});

describe('tool calls are audited', () => {
  it('records a start before the call and an end after it', async () => {
    const sink = new MemorySink();
    let seenBeforeRun: string[] = [];
    const db = database({
      async executeQuery() {
        seenBeforeRun = sink.events.map((e) => e.type);
        return { rows: [{ n: 1 }, { n: 2 }], rowCount: 2, executionTimeMs: 1, truncated: true };
      },
    });

    const result = await executeTool('execute_query', { sql: 'SELECT n FROM orders' }, context(sink, db));

    expect(result.success).toBe(true);
    expect(seenBeforeRun).toEqual(['tool_start']);
    expect(sink.events.map((e) => e.type)).toEqual(['tool_start', 'tool_end']);
    expect(sink.events[0]).toMatchObject({ tool: 'execute_query', input: { sql: 'SELECT n FROM orders' }, interface: 'sdk', v: 1 });
    expect(sink.events[1]).toMatchObject({ outcome: 'ok', row_count: 2, truncated: true });
    expect((sink.events[1] as { call: string }).call).toBe((sink.events[0] as { call: string }).call);
  });

  it('never logs result rows', async () => {
    const sink = new MemorySink();
    const db = database({
      async executeQuery() { return { rows: [{ secret: 'hunter2' }], rowCount: 1, executionTimeMs: 1 }; },
    });
    await executeTool('execute_query', { sql: 'SELECT secret FROM orders' }, context(sink, db));
    expect(JSON.stringify(sink.events)).not.toContain('hunter2');
  });

  it('records a rejected query with its reason and does not reach the database', async () => {
    const sink = new MemorySink();
    let called = false;
    const db = database({ async executeQuery() { called = true; return { rows: [], rowCount: 0, executionTimeMs: 0 }; } });

    await executeTool('execute_query', { sql: 'DROP TABLE orders' }, context(sink, db));

    expect(called).toBe(false);
    expect(sink.events[1]).toMatchObject({ type: 'tool_end', outcome: 'rejected', reason: 'validation' });
  });

  it('records an access policy refusal, including the name that was asked for', async () => {
    const sink = new MemorySink();
    const policy = AccessPolicy.compile({ deny: ['orders'] });

    await executeTool('describe_table', { table: 'orders' }, context(sink, database(), { accessPolicy: policy }));
    await executeTool('execute_query', { sql: 'SELECT total FROM orders' }, context(sink, database(), { accessPolicy: policy }));

    const ends = sink.events.filter((e) => e.type === 'tool_end');
    expect(ends[0]).toMatchObject({ outcome: 'rejected', reason: 'access_policy' });
    expect(ends[1]).toMatchObject({ outcome: 'rejected', reason: 'access_policy' });
    expect(sink.events.find((e) => e.type === 'tool_start' && (e as { input: { sql?: string } }).input.sql)).toMatchObject({
      input: { sql: 'SELECT total FROM orders' },
    });
  });

  it.each([
    ['connect ECONNREFUSED 127.0.0.1:3306', 'connection'],
    ['Query timed out after 10000 ms and was cancelled.', 'timeout'],
    ["Unknown column 'x' in 'field list'", 'database'],
  ])('classifies a database failure: %s', async (message, reason) => {
    const sink = new MemorySink();
    const db = database({ async executeQuery() { throw new Error(message); } });

    await executeTool('execute_query', { sql: 'SELECT n FROM orders' }, context(sink, db));

    expect(sink.events[1]).toMatchObject({ outcome: 'error', reason, error: message });
  });

  it('logs the other tools with their inputs', async () => {
    const sink = new MemorySink();
    const ctx = context(sink);
    await executeTool('list_tables', {}, ctx);
    await executeTool('describe_tables', { tables: ['orders', 'users'] }, ctx);
    await executeTool('get_relationships', { table: 'orders' }, ctx);

    const starts = sink.events.filter((e) => e.type === 'tool_start') as Array<{ tool: string; input: unknown }>;
    expect(starts.map((e) => e.tool)).toEqual(['list_tables', 'describe_tables', 'get_relationships']);
    expect(starts[1]?.input).toEqual({ tables: ['orders', 'users'] });
    expect(starts[2]?.input).toEqual({ table: 'orders' });
  });

  it('does not run the call when the start line cannot be written', async () => {
    const sink = new MemorySink();
    sink.failFrom = 0;
    let called = false;
    const db = database({ async executeQuery() { called = true; return { rows: [], rowCount: 0, executionTimeMs: 0 }; } });

    const result = await executeTool('execute_query', { sql: 'SELECT n FROM orders' }, context(sink, db));

    expect(called).toBe(false);
    expect(result).toMatchObject({ success: false, executionAttempted: false, reason: 'audit' });
    expect(result.error).toMatch(/not run/);
  });

  it('withholds the result when the end line cannot be written', async () => {
    const sink = new MemorySink();
    sink.failFrom = 1;
    let called = false;
    const db = database({ async executeQuery() { called = true; return { rows: [{ n: 1 }], rowCount: 1, executionTimeMs: 0 }; } });

    const result = await executeTool('execute_query', { sql: 'SELECT n FROM orders' }, context(sink, db));

    expect(called).toBe(true);
    expect(result).toMatchObject({ success: false, executionAttempted: true, reason: 'audit' });
    expect(result.data).toBeUndefined();
    expect(result.error).toMatch(/withheld/);
  });

  it('does nothing without an audit context', async () => {
    const ctx = context(new MemorySink());
    delete ctx.audit;
    await expect(executeTool('list_tables', {}, ctx)).resolves.toMatchObject({ success: true });
  });
});

describe('Agent audit trail', () => {
  const answering = (text: string, useTool = true) => ({
    name: 'fake',
    async generate(request: { tools: Record<string, { execute: (input: unknown) => Promise<unknown> }> }): Promise<ModelResponse> {
      if (useTool) await request.tools.execute_query!.execute({ sql: 'SELECT n FROM orders' });
      return { text, steps: 2, toolCalls: useTool ? 1 : 0 };
    },
  });

  it('stamps the question, its tool calls and its answer with one question id', async () => {
    const sink = new MemorySink();
    const agent = new Agent(answering('There are 2.') as never, context(sink));

    await agent.ask('  how many orders?  ');

    const types = sink.events.map((e) => e.type);
    expect(types[0]).toBe('question');
    expect(types.at(-1)).toBe('answer');
    expect(types).toContain('tool_start');
    const ids = new Set(sink.events.map((e) => e.question_id));
    expect(ids.size).toBe(1);
    expect([...ids][0]).toMatch(/^q_/);
    expect(sink.events[0]).toMatchObject({ question: 'how many orders?' });
    expect(sink.events.at(-1)).toMatchObject({ type: 'answer', tool_calls: 1, incomplete: false });
  });

  it('gives each question its own id', async () => {
    const sink = new MemorySink();
    const agent = new Agent(answering('ok', false) as never, context(sink));
    await agent.ask('one');
    await agent.ask('two');
    const ids = sink.events.filter((e) => e.type === 'question').map((e) => e.question_id);
    expect(new Set(ids).size).toBe(2);
  });

  it('stops before doing anything when the question cannot be recorded', async () => {
    const sink = new MemorySink();
    sink.failFrom = 0;
    let modelCalled = false;
    const provider = { name: 'fake', async generate() { modelCalled = true; return { text: 'x' }; } };

    await expect(new Agent(provider as never, context(sink)).ask('hi')).rejects.toBeInstanceOf(AuditLogError);
    expect(modelCalled).toBe(false);
  });

  it('throws instead of answering when a tool call cannot be recorded', async () => {
    const sink = new MemorySink();
    // question, then the schema discovery start and end succeed; the model's own query fails.
    sink.failFrom = 4;
    const agent = new Agent(answering('There are 2.') as never, context(sink));

    await expect(agent.ask('how many orders?')).rejects.toThrow(/audit log could not be written/);
  });
});

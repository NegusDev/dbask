import { describe, expect, it } from 'vitest';
import { Agent, isConnectionFailure } from '../src/core/agent/agent.js';
import type { DatabaseAdapter, ModelRequest, ModelResponse, ToolContext } from '../src/core/types/index.js';

const ipv6 = 'connect ENETUNREACH 2406:da1a:6b0:f61b:1234::1:5432 - Local (:::0)';

function context(overrides: Partial<DatabaseAdapter>): ToolContext {
  return {
    database: {
      dialect: 'postgres',
      async listTables() { return []; },
      async describeTable() { throw new Error('not used'); },
      async getRelationships() { return []; },
      async executeQuery() { return { rows: [], rowCount: 0, executionTimeMs: 0 }; },
      async explainQuery() { return { sql: 'SELECT 1', plan: [] }; },
      ...overrides,
    },
    safety: { readOnly: true, maxRows: 500, queryTimeoutMs: 10_000, maxResultBytes: 1_048_576 },
  };
}

describe('isConnectionFailure', () => {
  it.each([ipv6, 'connect ECONNREFUSED 127.0.0.1:5432', 'getaddrinfo ENOTFOUND db.example.com', 'Connection terminated due to connection timeout'])(
    'recognises: %s',
    (message) => expect(isConnectionFailure(message)).toBe(true),
  );

  it('ignores ordinary SQL errors', () => {
    expect(isConnectionFailure('column "x" does not exist')).toBe(false);
    expect(isConnectionFailure(undefined)).toBe(false);
  });
});

describe('Agent connection failures', () => {
  it('reports an unreachable database without calling the model', async () => {
    let called = false;
    const provider = {
      name: 'fake',
      async generate(): Promise<ModelResponse> { called = true; return { text: 'I can only help with questions about the connected database.' }; },
    };
    const agent = new Agent(provider, context({ async getRelationships() { throw new Error(ipv6); } }));

    const result = await agent.ask('a list of users');

    expect(called).toBe(false);
    expect(result.text).toBe(`Cannot reach the database: ${ipv6}.`);
    expect(result.incomplete).toBe(true);
  });

  it('replaces the model answer when a tool hits a connection error mid-run', async () => {
    const provider = {
      name: 'fake',
      async generate(request: ModelRequest): Promise<ModelResponse> {
        const tools = request.tools as Record<string, { execute: (input: unknown) => Promise<unknown> }>;
        await tools.list_tables!.execute({});
        return { text: 'I can only help with questions about the connected database.', steps: 2, toolCalls: 1 };
      },
    };
    const agent = new Agent(provider, context({ async listTables() { throw new Error('connect ECONNREFUSED 10.0.0.1:5432'); } }));

    const result = await agent.ask('a list of users');

    expect(result.text).toBe('Cannot reach the database: connect ECONNREFUSED 10.0.0.1:5432.');
    expect(result.incomplete).toBe(true);
  });
});

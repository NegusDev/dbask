import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const root = resolve(import.meta.dirname, '..');
const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

function start(env: Record<string, string>) {
  return spawn(process.execPath, ['--import', 'tsx', 'src/cli.ts', 'mcp'], {
    cwd: root,
    env: {
      PATH: process.env.PATH ?? '',
      SystemRoot: process.env.SystemRoot ?? '',
      DOTENV_CONFIG_PATH: resolve(root, 'does-not-exist.env'),
      DB_DRIVER: 'mysql',
      DB_HOST: '127.0.0.1',
      DB_PORT: '1',
      DB_NAME: 'nothing',
      DB_USER: 'nobody',
      ...env,
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
}

describe('dbask mcp audit log', () => {
  it('records the tool calls an MCP client makes', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dbask-audit-'));
    dirs.push(dir);
    const path = join(dir, 'audit.jsonl');
    const child = start({ DBASK_AUDIT_LOG: path });

    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr += chunk; });
    const send = (message: unknown): void => { child.stdin.write(`${JSON.stringify(message)}\n`); };
    const waitFor = async (id: number): Promise<Record<string, any>> => {
      const deadline = Date.now() + 30_000;
      while (Date.now() < deadline) {
        const found = stdout.split('\n').filter(Boolean).map((l) => JSON.parse(l) as Record<string, any>).find((m) => m.id === id);
        if (found) return found;
        await new Promise((r) => setTimeout(r, 50));
      }
      throw new Error(`No response ${id}\nstdout: ${stdout}\nstderr: ${stderr}`);
    };

    send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'raw', version: '1' } } });
    await waitFor(1);
    send({ jsonrpc: '2.0', method: 'notifications/initialized' });
    send({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'execute_query', arguments: { sql: 'DELETE FROM customers' } } });
    expect((await waitFor(2)).result.isError).toBe(true);
    send({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'list_tables', arguments: {} } });
    expect((await waitFor(3)).result.isError).toBe(true);

    child.stdin.end();
    await once(child, 'exit');

    const events = (await readFile(path, 'utf8')).trim().split('\n').map((line) => JSON.parse(line));
    expect(events.map((e) => `${e.type}:${e.tool}`)).toEqual([
      'tool_start:execute_query',
      'tool_end:execute_query',
      'tool_start:list_tables',
      'tool_end:list_tables',
    ]);
    expect(events[0]).toMatchObject({ interface: 'mcp', input: { sql: 'DELETE FROM customers' } });
    expect(events[1]).toMatchObject({ outcome: 'rejected', reason: 'validation' });
    expect(events[3]).toMatchObject({ outcome: 'error', reason: 'connection' });
    expect(new Set(events.map((e) => e.session)).size).toBe(1);
    expect(stderr).toContain('audit log on');
  }, 60_000);

  it('refuses to start when the audit log cannot be written', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dbask-audit-'));
    dirs.push(dir);
    const child = start({ DBASK_AUDIT_LOG: dir }); // a directory is not a writable file

    let stderr = '';
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr += chunk; });
    child.stdout.resume();
    const [code] = (await once(child, 'exit')) as [number | null];

    expect(code).not.toBe(0);
    expect(stderr).toMatch(/Cannot write the audit log/);
  }, 40_000);
});

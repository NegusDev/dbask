import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = resolve(import.meta.dirname, '..');
const entry = join(root, 'src/cli.ts');

/** Starts `dbask mcp` in `cwd`, collects stderr until `done` matches or the process exits, then stops it. */
async function runMcp(cwd: string, env: Record<string, string>, done: RegExp): Promise<{ stderr: string; exitCode: number | null }> {
  const child = spawn(process.execPath, ['--import', pathToFileURL(resolve(root, 'node_modules/tsx/dist/loader.mjs')).href, entry, 'mcp'], {
    cwd,
    env: {
      PATH: process.env.PATH ?? '',
      SystemRoot: process.env.SystemRoot ?? '',
      DOTENV_CONFIG_PATH: join(cwd, 'no.env'),
      DB_DRIVER: 'mysql',
      DB_HOST: '127.0.0.1',
      DB_PORT: '1',
      DB_NAME: 'nothing',
      DB_USER: 'nobody',
      ...env,
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr += chunk; });
  child.stdout.resume();

  const exited = once(child, 'exit');
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline && child.exitCode === null && !done.test(stderr)) {
    await new Promise((r) => setTimeout(r, 50));
  }

  if (child.exitCode === null) child.stdin.end();
  const [exitCode] = (await exited) as [number | null];
  return { stderr, exitCode };
}

describe('dbask mcp business context', () => {
  it('refuses to start when context is on but no dbask.md is in the working directory', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'dbask-mcp-'));
    try {
      const { stderr, exitCode } = await runMcp(cwd, { DBASK_MCP_CONTEXT: 'on' }, /DBASK_CONTEXT_FILE/);
      expect(stderr).toMatch(/no dbask\.md was found/);
      expect(stderr).toMatch(/DBASK_CONTEXT_FILE/);
      expect(exitCode).not.toBe(0);
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  }, 40_000);

  it('loads the file named by DBASK_CONTEXT_FILE from another directory', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'dbask-mcp-'));
    const dir = await mkdtemp(join(tmpdir(), 'dbask-ctx-'));
    try {
      const file = join(dir, 'rules.md');
      await writeFile(file, '# Rules', 'utf8');
      const { stderr } = await runMcp(cwd, { DBASK_MCP_CONTEXT: 'on', DBASK_CONTEXT_FILE: file }, /business context loaded/);
      expect(stderr).toContain(`business context loaded from ${file}`);
    } finally {
      await rm(cwd, { recursive: true, force: true });
      await rm(dir, { recursive: true, force: true });
    }
  }, 40_000);

  it('refuses to start when DBASK_CONTEXT_FILE points at a missing file', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'dbask-mcp-'));
    try {
      const { stderr, exitCode } = await runMcp(cwd, { DBASK_MCP_CONTEXT: 'on', DBASK_CONTEXT_FILE: 'nope.md' }, /was not found/);
      expect(stderr).toMatch(/nope\.md was not found/);
      expect(exitCode).not.toBe(0);
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  }, 40_000);
});

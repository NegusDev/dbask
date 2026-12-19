import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { globalEnvPath, loadEnvFiles } from '../src/config/env-files.js';

const dirs: string[] = [];
async function temp(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'dbask-env-'));
  dirs.push(dir);
  return dir;
}
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function setup() {
  const home = await temp();
  const cwd = await temp();
  const globalFile = globalEnvPath({}, { home, platform: 'linux' });
  await mkdir(join(home, '.config', 'dbask'), { recursive: true });
  return { home, cwd, globalFile };
}

describe('globalEnvPath', () => {
  it('uses XDG_CONFIG_HOME, then ~/.config, on Linux and macOS', () => {
    expect(globalEnvPath({ XDG_CONFIG_HOME: '/x' }, { home: '/h', platform: 'linux' })).toBe(join('/x', 'dbask', '.env'));
    expect(globalEnvPath({}, { home: '/h', platform: 'darwin' })).toBe(join('/h', '.config', 'dbask', '.env'));
  });
  it('uses APPDATA on Windows', () => {
    expect(globalEnvPath({ APPDATA: 'C:\\Users\\e\\AppData\\Roaming' }, { home: 'C:\\h', platform: 'win32' })).toBe(
      join('C:\\Users\\e\\AppData\\Roaming', 'dbask', '.env'),
    );
  });
});

describe('loadEnvFiles', () => {
  it('reads the global file when the current folder has none', async () => {
    const { home, cwd, globalFile } = await setup();
    await writeFile(globalFile, 'DB_NAME=global\nAI_MODEL=m\n');
    const env: NodeJS.ProcessEnv = {};
    const loaded = loadEnvFiles(env, { cwd, home, platform: 'linux' });
    expect(env.DB_NAME).toBe('global');
    expect(loaded).toEqual([globalFile]);
  });

  it('lets the folder .env win over the global file, and the environment win over both', async () => {
    const { home, cwd, globalFile } = await setup();
    await writeFile(globalFile, 'DB_NAME=global\nDB_HOST=globalhost\nDB_USER=globaluser\n');
    await writeFile(join(cwd, '.env'), 'DB_NAME=local\nDB_HOST=localhost\n');
    const env: NodeJS.ProcessEnv = { DB_NAME: 'shell' };
    loadEnvFiles(env, { cwd, home, platform: 'linux' });
    expect(env).toMatchObject({ DB_NAME: 'shell', DB_HOST: 'localhost', DB_USER: 'globaluser' });
  });

  it('lets DBASK_ENV_FILE win over the folder .env', async () => {
    const { home, cwd } = await setup();
    const other = join(await temp(), 'prod.env');
    await writeFile(other, 'DB_NAME=prod\n');
    await writeFile(join(cwd, '.env'), 'DB_NAME=local\n');
    const env: NodeJS.ProcessEnv = { DBASK_ENV_FILE: other };
    const loaded = loadEnvFiles(env, { cwd, home, platform: 'linux' });
    expect(env.DB_NAME).toBe('prod');
    expect(loaded[0]).toBe(other);
  });

  it('fails when DBASK_ENV_FILE points at a missing file', async () => {
    const { home, cwd } = await setup();
    expect(() => loadEnvFiles({ DBASK_ENV_FILE: 'nope.env' }, { cwd, home, platform: 'linux' })).toThrow(/nope\.env was not found/);
  });

  it('resolves relative path settings against the file that set them', async () => {
    const { home, cwd, globalFile } = await setup();
    await writeFile(globalFile, 'DBASK_POLICY_FILE=policy.json\nDBASK_AUDIT_LOG=/abs/audit.jsonl\n');
    const env: NodeJS.ProcessEnv = {};
    loadEnvFiles(env, { cwd, home, platform: 'linux' });
    expect(env.DBASK_POLICY_FILE).toBe(join(home, '.config', 'dbask', 'policy.json'));
    expect(env.DBASK_AUDIT_LOG).toBe('/abs/audit.jsonl');
  });

  it('does nothing when no file exists', async () => {
    const { home, cwd } = await setup();
    const env: NodeJS.ProcessEnv = {};
    expect(loadEnvFiles(env, { cwd, home, platform: 'linux' })).toEqual([]);
    expect(env).toEqual({});
  });
});

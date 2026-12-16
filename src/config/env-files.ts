import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { parse } from 'dotenv';

/** Settings that hold a file path. A relative one in an env file is relative to that file. */
const PATH_KEYS = ['DBASK_POLICY_FILE', 'DBASK_AUDIT_LOG', 'DBASK_CONTEXT_FILE'];

export interface EnvFilesOptions {
  cwd?: string;
  platform?: NodeJS.Platform;
  home?: string;
}

/** Where `dbask init --global` writes, and the last place dbask looks for settings. */
export function globalEnvPath(env: NodeJS.ProcessEnv = process.env, options: EnvFilesOptions = {}): string {
  const platform = options.platform ?? process.platform;
  const home = options.home ?? homedir();
  if (platform === 'win32') return join(env.APPDATA?.trim() || join(home, 'AppData', 'Roaming'), 'dbask', '.env');
  return join(env.XDG_CONFIG_HOME?.trim() || join(home, '.config'), 'dbask', '.env');
}

/**
 * Fills `env` from .env files without overriding anything already set, so the
 * first source to define a variable wins:
 *
 * 1. variables already in the environment
 * 2. the file named by `DBASK_ENV_FILE` (it must exist)
 * 3. `.env` in the current folder
 * 4. the global file (see `globalEnvPath`)
 *
 * Returns the files it read, in that order, so `dbask validate` can say where
 * the settings came from. An unreadable global or folder file is skipped; an
 * explicit `DBASK_ENV_FILE` that cannot be read is an error.
 */
export function loadEnvFiles(env: NodeJS.ProcessEnv = process.env, options: EnvFilesOptions = {}): string[] {
  const cwd = options.cwd ?? process.cwd();
  const candidates: Array<{ path: string; required: boolean }> = [];
  const explicit = env.DBASK_ENV_FILE?.trim();
  if (explicit) candidates.push({ path: resolve(cwd, explicit), required: true });
  candidates.push({ path: resolve(cwd, '.env'), required: false });
  candidates.push({ path: globalEnvPath(env, options), required: false });

  const loaded: string[] = [];
  const seen = new Set<string>();
  for (const { path, required } of candidates) {
    if (seen.has(path)) continue;
    seen.add(path);

    let values: Record<string, string>;
    try {
      values = parse(readFileSync(path));
    } catch (error) {
      const missing = (error as NodeJS.ErrnoException).code === 'ENOENT';
      if (required) {
        throw new Error(
          missing ? `The env file ${path} was not found (set by DBASK_ENV_FILE).` : `The env file ${path} could not be read: ${(error as Error).message}`,
        );
      }
      continue;
    }

    for (const [key, value] of Object.entries(values)) {
      if (env[key] !== undefined) continue;
      env[key] = PATH_KEYS.includes(key) && value && !isAbsolute(value) ? resolve(dirname(path), value) : value;
    }
    loaded.push(path);
  }
  return loaded;
}

let loadedFiles: string[] = [];

/** Loads the files into `process.env` once and remembers which ones were read. */
export function loadProcessEnvFiles(): string[] {
  loadedFiles = loadEnvFiles(process.env);
  return loadedFiles;
}

export function loadedEnvFiles(): readonly string[] {
  return loadedFiles;
}

import { access, readFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import { resolve } from 'node:path';
import type { DatabaseContext } from '../core/types/index.js';

export const DEFAULT_DATABASE_CONTEXT_FILE = 'dbask.md';

/** The file name before 0.2.0. It is no longer read; `validate` warns when it is found. */
export const LEGACY_DATABASE_CONTEXT_FILE = 'sql-ai.md';

/**
 * Returns the path of a leftover pre-0.2.0 context file in `cwd`, or undefined.
 * This only checks that the file exists; it never loads or uses its content.
 */
export async function findLegacyContextFile(cwd: string = process.cwd()): Promise<string | undefined> {
  const path = resolve(cwd, LEGACY_DATABASE_CONTEXT_FILE);

  try {
    await access(path, constants.F_OK);
    return path;
  } catch {
    return undefined;
  }
}

export interface DatabaseContextLoaderOptions {
  cwd?: string;
  /** A file name, or a path (absolute, or relative to `cwd`). */
  fileName?: string;
  /** Fail instead of returning an empty context when the file is missing or empty. */
  required?: boolean;
}

/**
 * Reads `DBASK_CONTEXT_FILE`. When it is set the file must exist: a path someone
 * typed that points nowhere is a mistake to report, not a reason to run without context.
 */
export function contextOptionsFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): Pick<DatabaseContextLoaderOptions, 'fileName' | 'required'> {
  const fileName = env.DBASK_CONTEXT_FILE?.trim();
  return fileName ? { fileName, required: true } : {};
}

/**
 * Loads optional, user-authored business/domain context for the connected database.
 * Missing context is normal and never prevents the harness from running.
 */
export async function loadDatabaseContext(
  options: DatabaseContextLoaderOptions = {},
): Promise<DatabaseContext> {
  const cwd = options.cwd ?? process.cwd();
  const fileName = options.fileName ?? DEFAULT_DATABASE_CONTEXT_FILE;
  const path = resolve(cwd, fileName);

  try {
    await access(path, constants.R_OK);
    const content = (await readFile(path, 'utf8')).trim();

    if (!content) {
      if (options.required) throw new Error(`The context file ${path} is empty.`);
      return {};
    }

    return { content, source: path };
  } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error
      ? (error as { code?: string }).code
      : undefined;

    if (code === 'ENOENT') {
      if (options.required) throw new Error(`The context file ${path} was not found (set by DBASK_CONTEXT_FILE).`);
      return {};
    }

    throw error;
  }
}

/** The message for `DBASK_MCP_CONTEXT=on` without a context file, shown at startup and by the tool. */
export function missingContextMessage(cwd: string = process.cwd()): string {
  return (
    `DBASK_MCP_CONTEXT is on but no dbask.md was found in ${cwd}. ` +
    'MCP clients often start servers in their own directory: set DBASK_CONTEXT_FILE to the full path of the file, ' +
    'or turn DBASK_MCP_CONTEXT off.'
  );
}

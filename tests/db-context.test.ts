import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { contextOptionsFromEnv, findLegacyContextFile, loadDatabaseContext } from '../src/context/db-context.js';

describe('Database context', () => {
  it('returns empty context when dbask.md does not exist', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'sql-ai-context-'));

    try {
      await expect(loadDatabaseContext({ cwd })).resolves.toEqual({});
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  });

  it('loads user-defined context from dbask.md', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'sql-ai-context-'));
    const content = '# Database Context\n\nThis is a school management database.';

    try {
      await writeFile(join(cwd, 'dbask.md'), content, 'utf8');

      await expect(loadDatabaseContext({ cwd })).resolves.toMatchObject({
        content,
        source: join(cwd, 'dbask.md'),
      });
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  });

  it('treats an empty dbask.md as no context', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'sql-ai-context-'));

    try {
      await writeFile(join(cwd, 'dbask.md'), '   \n', 'utf8');
      await expect(loadDatabaseContext({ cwd })).resolves.toEqual({});
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  });

  it('finds a leftover sql-ai.md without reading it', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'sql-ai-context-'));

    try {
      expect(await findLegacyContextFile(cwd)).toBeUndefined();

      await writeFile(join(cwd, 'sql-ai.md'), '# old rules');
      expect(await findLegacyContextFile(cwd)).toBe(join(cwd, 'sql-ai.md'));

      // The old file is never loaded as context.
      expect(await loadDatabaseContext({ cwd })).toEqual({});
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  });

  describe('DBASK_CONTEXT_FILE', () => {
    it('is not required when the variable is unset or blank', () => {
      expect(contextOptionsFromEnv({})).toEqual({});
      expect(contextOptionsFromEnv({ DBASK_CONTEXT_FILE: '  ' })).toEqual({});
    });

    it('reads an absolute path, whatever the working directory', async () => {
      const dir = await mkdtemp(join(tmpdir(), 'dbask-context-'));
      const elsewhere = await mkdtemp(join(tmpdir(), 'dbask-cwd-'));

      try {
        const file = join(dir, 'school.md');
        await writeFile(file, '# School rules', 'utf8');
        const options = contextOptionsFromEnv({ DBASK_CONTEXT_FILE: file });

        await expect(loadDatabaseContext({ ...options, cwd: elsewhere })).resolves.toEqual({
          content: '# School rules',
          source: file,
        });
      } finally {
        await rm(dir, { recursive: true, force: true });
        await rm(elsewhere, { recursive: true, force: true });
      }
    });

    it('resolves a relative path against the working directory', async () => {
      const cwd = await mkdtemp(join(tmpdir(), 'dbask-context-'));

      try {
        await writeFile(join(cwd, 'notes.md'), 'rules', 'utf8');
        const options = contextOptionsFromEnv({ DBASK_CONTEXT_FILE: 'notes.md' });

        expect((await loadDatabaseContext({ ...options, cwd })).content).toBe('rules');
      } finally {
        await rm(cwd, { recursive: true, force: true });
      }
    });

    it('fails when the named file is missing or empty, instead of running without context', async () => {
      const cwd = await mkdtemp(join(tmpdir(), 'dbask-context-'));

      try {
        const options = contextOptionsFromEnv({ DBASK_CONTEXT_FILE: 'missing.md' });
        await expect(loadDatabaseContext({ ...options, cwd })).rejects.toThrow(/missing\.md was not found/);

        await writeFile(join(cwd, 'empty.md'), '\n', 'utf8');
        const empty = contextOptionsFromEnv({ DBASK_CONTEXT_FILE: 'empty.md' });
        await expect(loadDatabaseContext({ ...empty, cwd })).rejects.toThrow(/empty\.md is empty/);
      } finally {
        await rm(cwd, { recursive: true, force: true });
      }
    });
  });
});

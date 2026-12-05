import { describe, expect, it, vi } from 'vitest';
import { connectionHint, withConnectionHints } from '../src/database/connection-hints.js';
import type { DatabaseAdapter } from '../src/core/types/index.js';

describe('connectionHint', () => {
  it.each([
    'connection is insecure (try using `sslmode=require`)',
    'no pg_hba.conf entry for host "1.2.3.4", user "u", database "d", no encryption',
    'SSL connection is required. Please specify SSL options and retry.',
    'Connections using insecure transport are prohibited while --require_secure_transport=ON.',
    'SSL/TLS required',
  ])('points to DB_SSL for: %s', (message) => {
    expect(connectionHint(message, 'disable')).toMatch(/DB_SSL=require/);
    expect(connectionHint(message, undefined)).toMatch(/DB_SSL=require/);
  });

  it('does not add a hint to unrelated errors, or when TLS is already on', () => {
    expect(connectionHint('password authentication failed for user "u"', 'disable')).toBeUndefined();
    expect(connectionHint('connect ECONNREFUSED 127.0.0.1:5432', 'disable')).toBeUndefined();
    expect(connectionHint('connection is insecure', 'require')).toBeUndefined();
  });

  it('explains an unreachable IPv6 address and points Supabase users to the Session pooler', () => {
    const message = 'connect ENETUNREACH 2406:da1a:6b0:f61b:1234::1:5432 - Local (:::0)';
    expect(connectionHint(message, 'require')).toMatch(/Session pooler/);
    expect(connectionHint('connect ENETUNREACH 10.0.0.1:5432', 'require')).toBeUndefined();
  });

  it('explains certificate failures when verifying', () => {
    expect(connectionHint('self-signed certificate in certificate chain', 'verify-full')).toMatch(/NODE_EXTRA_CA_CERTS/);
    expect(connectionHint('self-signed certificate', 'require')).toBeUndefined();
  });
});

describe('withConnectionHints', () => {
  function adapter(error?: unknown): DatabaseAdapter {
    const fail = async () => {
      throw error;
    };
    return {
      dialect: 'postgres',
      listTables: error ? fail : vi.fn(async () => [{ name: 'users', kind: 'table' as const }]),
      describeTable: fail,
      getRelationships: fail,
      executeQuery: fail,
      explainQuery: fail,
      close: vi.fn(async () => undefined),
    } as unknown as DatabaseAdapter;
  }

  it('adds the hint to every method that can fail and keeps the cause', async () => {
    const original = new Error('connection is insecure (try using `sslmode=require`)');
    const wrapped = withConnectionHints(adapter(original), 'disable');

    for (const call of [
      () => wrapped.listTables(),
      () => wrapped.describeTable('t'),
      () => wrapped.getRelationships(),
      () => wrapped.executeQuery('SELECT 1'),
      () => wrapped.explainQuery('SELECT 1'),
    ]) {
      const error = (await call().catch((e: Error) => e)) as Error;
      expect(error.message).toContain('connection is insecure');
      expect(error.message).toContain('Set DB_SSL=require');
      expect(error.cause).toBe(original);
    }
  });

  it('passes results, other errors, dialect and close through unchanged', async () => {
    const ok = withConnectionHints(adapter(), 'disable');
    expect(ok.dialect).toBe('postgres');
    expect(await ok.listTables()).toEqual([{ name: 'users', kind: 'table' }]);
    await ok.close?.();

    const other = new Error('password authentication failed');
    await expect(withConnectionHints(adapter(other), 'disable').listTables()).rejects.toBe(other);
  });
});

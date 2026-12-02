import { describe, expect, it, vi } from 'vitest';
import { checkQueryAccess, type SchemaLookup } from '../src/safety/access-enforcement.js';
import { AccessPolicy } from '../src/safety/access-policy.js';
import type { SqlDialect, TableSchema } from '../src/core/types/index.js';

const columns: Record<string, string[]> = {
  users: ['id', 'name', 'email', 'password_hash'],
  orders: ['id', 'user_id', 'total'],
  contacts: ['id', 'email'],
  audit_log: ['id', 'action'],
};

function lookup(): SchemaLookup {
  return {
    listTables: async () => Object.keys(columns).map((name) => ({ name, kind: 'table' as const })),
    describeTable: async (name: string) =>
      ({
        table: { name, kind: 'table' },
        columns: (columns[name.split('.').pop()!] ?? []).map((column) => ({ name: column, dataType: 'text', nullable: true })),
      }) as TableSchema,
  };
}

const deny = AccessPolicy.compile({ deny: ['users.email', 'users.password_hash', 'audit_log'] });

async function check(sql: string, dialect: SqlDialect = 'mysql', policy = deny) {
  return checkQueryAccess(sql, dialect, policy, lookup());
}

const allowedBoth = [
  'SELECT id, name FROM users',
  'SELECT COUNT(*) FROM users',
  'SELECT u.id, o.total FROM users u JOIN orders o ON o.user_id = u.id',
  'SELECT total * 2 AS double_total FROM orders',
  'SELECT * FROM orders',
  'SELECT * FROM contacts',
  'SELECT c.email FROM contacts c',
  'SELECT id FROM users ORDER BY name LIMIT 5',
  "SELECT 'email' AS label, id FROM users",
  'SELECT id FROM users -- email is hidden',
  'EXPLAIN SELECT id FROM users',
];

const rejectedBoth: Array<[string, RegExp]> = [
  ['SELECT email FROM users', /users\.email/],
  ['SELECT u.email FROM users u', /users\.email/],
  ['SELECT EMAIL FROM USERS', /users\.email/],
  ['SELECT password_hash FROM users', /users\.password_hash/],
  ['SELECT id FROM users ORDER BY email', /users\.email/],
  ['SELECT COUNT(*) FROM users WHERE email LIKE \'a%\'', /users\.email/],
  ['SELECT id FROM users GROUP BY email', /users\.email/],
  ['SELECT 1 FROM users a JOIN users b USING (email)', /users\.email/],
  ['SELECT * FROM users', /SELECT \*/],
  ['SELECT u.* FROM users u', /SELECT \*/],
  ['SELECT DISTINCT * FROM users', /SELECT \*/],
  ['SELECT id, * FROM users', /SELECT \*/],
  ['SELECT (SELECT * FROM users LIMIT 1)', /SELECT \*/],
  ['SELECT * FROM audit_log', /audit_log/],
  ['SELECT x.action FROM public.audit_log x', /audit_log/],
  ['SELECT id FROM users NATURAL JOIN orders', /NATURAL JOIN/],
  ['SELECT id FROM users NATURAL LEFT JOIN contacts', /NATURAL JOIN/],
  ['SHOW COLUMNS FROM users', /SHOW and DESCRIBE/],
  ['DESCRIBE users', /SHOW and DESCRIBE/],
  ['SELECT column_name FROM information_schema.columns', /System catalogs/],
  ['SELECT table_name FROM INFORMATION_SCHEMA.TABLES', /System catalogs/],
  ['EXPLAIN SELECT email FROM users', /users\.email/],
  ['WITH x AS (SELECT email FROM users) SELECT * FROM x', /users\.email/],
];

describe('checkQueryAccess', () => {
  for (const dialect of ['mysql', 'postgres'] as const) {
    describe(dialect, () => {
      it.each(allowedBoth)('allows %s', async (sql) => {
        expect(await check(sql, dialect)).toEqual({ ok: true });
      });

      it.each(rejectedBoth)('rejects %s', async (sql, reason) => {
        const result = await check(sql, dialect);
        expect(result.ok).toBe(false);
        if (!result.ok) expect(result.reason).toMatch(reason);
      });
    });
  }

  it('rejects quoted identifiers for the dialect that uses them', async () => {
    expect((await check('SELECT `Email` FROM `users`', 'mysql')).ok).toBe(false);
    expect((await check('SELECT "email" FROM "users"', 'postgres')).ok).toBe(false);
    expect((await check('SELECT "email" FROM "contacts"', 'postgres')).ok).toBe(true);
  });

  it('rejects a column of a visible table with the same name as a hidden one, on purpose', async () => {
    // contacts.email is not hidden, but users is also in the query.
    const result = await check('SELECT c.email FROM contacts c JOIN users u ON u.id = c.id', 'postgres');
    expect(result.ok).toBe(false);
  });

  describe('PostgreSQL whole-row references', () => {
    it.each([
      'SELECT users FROM users',
      'SELECT row_to_json(users) FROM users',
      'SELECT to_jsonb(u) FROM users u',
      'SELECT u::text FROM users AS u',
      'SELECT t FROM orders o JOIN users t ON t.id = o.user_id',
      'SELECT attname FROM pg_attribute',
      'SELECT relname FROM pg_class',
    ])('rejects %s', async (sql) => {
      expect((await check(sql, 'postgres')).ok).toBe(false);
    });

    it.each([
      'SELECT u.id FROM users u',
      'SELECT id FROM users AS u',
      'SELECT o.total FROM orders o, users u WHERE o.user_id = u.id',
      'SELECT pg_typeof(id) FROM users',
    ])('allows %s', async (sql) => {
      expect(await check(sql, 'postgres')).toEqual({ ok: true });
    });

    it('does not apply to MySQL', async () => {
      expect(await check('SELECT users FROM users', 'mysql')).toEqual({ ok: true });
    });
  });

  it('allows anything when the policy is inactive, without reading the schema', async () => {
    const spy = { listTables: vi.fn(), describeTable: vi.fn() };
    const result = await checkQueryAccess('SELECT * FROM users', 'mysql', AccessPolicy.none, spy);

    expect(result).toEqual({ ok: true });
    expect(spy.listTables).not.toHaveBeenCalled();
  });

  it('fails closed when the schema cannot be read', async () => {
    const broken: SchemaLookup = {
      listTables: async () => {
        throw new Error('connection lost');
      },
      describeTable: async () => {
        throw new Error('connection lost');
      },
    };
    const result = await checkQueryAccess('SELECT id FROM users', 'mysql', deny, broken);

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toMatch(/Could not verify the access policy: connection lost/);
  });

  it('fails closed when the SQL cannot be tokenized', async () => {
    const result = await check("SELECT 'unterminated FROM users");
    expect(result.ok).toBe(false);
  });

  describe('with an allow list', () => {
    const allow = AccessPolicy.compile({ allow: ['orders', 'users.id', 'users.name'] });

    it('rejects tables and columns that are not allowed', async () => {
      expect((await check('SELECT id, name FROM users', 'mysql', allow)).ok).toBe(true);
      expect((await check('SELECT * FROM orders', 'mysql', allow)).ok).toBe(true);
      expect((await check('SELECT email FROM users', 'mysql', allow)).ok).toBe(false);
      expect((await check('SELECT * FROM users', 'mysql', allow)).ok).toBe(false);
      expect((await check('SELECT id FROM contacts', 'mysql', allow)).ok).toBe(false);
    });
  });
});

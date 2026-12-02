import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { AccessPolicy, loadAccessPolicy } from '../src/safety/access-policy.js';
import type { TableSchema } from '../src/core/types/index.js';

function schema(table: string, columns: string[]): TableSchema {
  return {
    table: { name: table, kind: 'table' },
    columns: columns.map((name) => ({
      name,
      dataType: 'text',
      nullable: true,
      isPrimaryKey: false,
      isAutoIncrement: false,
    })),
  };
}

const schemas = [
  schema('users', ['id', 'name', 'email', 'password_hash']),
  schema('orders', ['id', 'user_id', 'total', 'api_token']),
  schema('audit_log', ['id', 'action']),
];

describe('AccessPolicy rules', () => {
  it('hides nothing without rules', () => {
    expect(AccessPolicy.none.isActive).toBe(false);
    expect(AccessPolicy.none.isTableHidden('users')).toBe(false);
    expect(AccessPolicy.none.isColumnHidden('users', 'email')).toBe(false);
  });

  it('denies a table or a single column', () => {
    const policy = AccessPolicy.compile({ deny: ['audit_log', 'users.email'] });

    expect(policy.isTableHidden('audit_log')).toBe(true);
    expect(policy.isColumnHidden('audit_log', 'id')).toBe(true);
    expect(policy.isTableHidden('users')).toBe(false);
    expect(policy.isColumnHidden('users', 'email')).toBe(true);
    expect(policy.isColumnHidden('users', 'name')).toBe(false);
  });

  it('matches wildcards, ignoring case and schema names', () => {
    const policy = AccessPolicy.compile({ deny: ['audit_*', '*.password*', '*.API_TOKEN'] });

    expect(policy.isTableHidden('AUDIT_events')).toBe(true);
    expect(policy.isTableHidden('public.audit_log')).toBe(true);
    expect(policy.isTableHidden('`audit_log`')).toBe(true);
    expect(policy.isColumnHidden('users', 'Password_Hash')).toBe(true);
    expect(policy.isColumnHidden('orders', 'api_token')).toBe(true);
    expect(policy.isColumnHidden('orders', 'total')).toBe(false);
  });

  it('treats regex characters in a rule literally', () => {
    const policy = AccessPolicy.compile({ deny: ['a.b'] });
    expect(policy.isColumnHidden('a', 'b')).toBe(true);
    expect(policy.isColumnHidden('a', 'x')).toBe(false);
    expect(AccessPolicy.compile({ deny: ['x+y'] }).isTableHidden('xxy')).toBe(false);
  });

  it('shows only allowed tables and columns when there is an allow list', () => {
    const policy = AccessPolicy.compile({ allow: ['orders', 'users.id', 'users.name'] });

    expect(policy.isTableHidden('orders')).toBe(false);
    expect(policy.isColumnHidden('orders', 'api_token')).toBe(false);
    expect(policy.isTableHidden('users')).toBe(false);
    expect(policy.isColumnHidden('users', 'id')).toBe(false);
    expect(policy.isColumnHidden('users', 'email')).toBe(true);
    expect(policy.isTableHidden('audit_log')).toBe(true);
    expect(policy.isTableHidden('a_table_added_next_month')).toBe(true);
  });

  it('lets deny win over allow', () => {
    const policy = AccessPolicy.compile({ allow: ['users'], deny: ['users.email'] });

    expect(policy.isColumnHidden('users', 'email')).toBe(true);
    expect(policy.isColumnHidden('users', 'name')).toBe(false);
    expect(AccessPolicy.compile({ allow: ['users'], deny: ['users'] }).isTableHidden('users')).toBe(true);
  });

  it('only narrows when sources are combined', () => {
    const policy = AccessPolicy.fromSources(
      { allow: ['users', 'orders'], deny: ['orders.total'] },
      { allow: ['orders', 'audit_log'], deny: ['users.email'] },
    );

    expect(policy.isTableHidden('users')).toBe(true); // second source does not allow it
    expect(policy.isTableHidden('audit_log')).toBe(true); // first source does not allow it
    expect(policy.isTableHidden('orders')).toBe(false);
    expect(policy.isColumnHidden('orders', 'total')).toBe(true); // deny lists are joined
  });

  it('rejects malformed rules and an empty allow list', () => {
    expect(() => AccessPolicy.compile({ deny: ['a.b.c'] })).toThrow(/Invalid access policy rule/);
    expect(() => AccessPolicy.compile({ deny: ['users.'] })).toThrow(/Invalid access policy rule/);
    expect(() => AccessPolicy.compile({ deny: ['  '] })).toThrow(/Invalid access policy rule/);
    expect(() => AccessPolicy.compile({ allow: [] })).toThrow(/empty/);
    expect(() => AccessPolicy.compile({ deny: 'users' as unknown as string[] })).toThrow(/list of strings/);
  });

  it('filters tables, schemas and relationships', () => {
    const policy = AccessPolicy.compile({ deny: ['audit_log', 'users.email'] });

    expect(policy.filterTables(schemas.map((s) => s.table)).map((t) => t.name)).toEqual(['users', 'orders']);
    expect(policy.filterSchema(schemas[0]!).columns.map((c) => c.name)).toEqual(['id', 'name', 'password_hash']);

    const relationships = [
      { table: 'orders', column: 'user_id', referencedTable: 'users', referencedColumn: 'id' },
      { table: 'audit_log', column: 'user_id', referencedTable: 'users', referencedColumn: 'id' },
      { table: 'orders', column: 'x', referencedTable: 'users', referencedColumn: 'email' },
    ];
    expect(policy.filterRelationships(relationships)).toEqual([relationships[0]]);
  });

  it('reports what is visible and which rules match nothing', () => {
    const policy = AccessPolicy.compile({ deny: ['audit_log', 'users.emial', 'users.email'] });
    const report = policy.report(schemas);

    expect(report.visibleTables).toEqual(['users', 'orders']);
    expect(report.hiddenTables).toEqual(['audit_log']);
    expect(report.hiddenColumns).toEqual(['users.email']);
    expect(report.unmatchedRules).toEqual(['users.emial']);
  });
});

describe('loadAccessPolicy', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dbask-policy-'));
  const write = (name: string, content: string): string => {
    const path = join(dir, name);
    writeFileSync(path, content);
    return path;
  };

  it('returns an inactive policy when nothing is configured', () => {
    expect(loadAccessPolicy({}).isActive).toBe(false);
  });

  it('reads the file and the env shortcuts together', () => {
    const file = write('ok.json', JSON.stringify({ deny: ['users.email'] }));
    const policy = loadAccessPolicy({ DBASK_POLICY_FILE: file, DBASK_DENY: 'audit_*, orders.total', DBASK_ALLOW: '' });

    expect(policy.isColumnHidden('users', 'email')).toBe(true);
    expect(policy.isTableHidden('audit_log')).toBe(true);
    expect(policy.isColumnHidden('orders', 'total')).toBe(true);
    expect(policy.isTableHidden('users')).toBe(false);
  });

  it('supports DBASK_ALLOW on its own', () => {
    const policy = loadAccessPolicy({ DBASK_ALLOW: 'users,orders' });
    expect(policy.isTableHidden('audit_log')).toBe(true);
    expect(policy.isTableHidden('users')).toBe(false);
  });

  it('fails instead of running without a policy', () => {
    expect(() => loadAccessPolicy({ DBASK_POLICY_FILE: join(dir, 'missing.json') })).toThrow(/Cannot read DBASK_POLICY_FILE/);
    expect(() => loadAccessPolicy({ DBASK_POLICY_FILE: write('bad.json', '{nope') })).toThrow(/not valid JSON/);
    expect(() => loadAccessPolicy({ DBASK_POLICY_FILE: write('typo.json', '{"denny":["users"]}') })).toThrow(
      /Only "deny" and "allow"/,
    );
    expect(() => loadAccessPolicy({ DBASK_POLICY_FILE: write('type.json', '{"deny":"users"}') })).toThrow(/invalid/);
  });
});

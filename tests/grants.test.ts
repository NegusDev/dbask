import { describe, expect, it } from 'vitest';
import { parseCli } from '../src/cli-args.js';
import { buildGrantScript, parseGrantsArgs, type GrantsDependencies } from '../src/commands/grants.js';
import { AccessPolicy } from '../src/safety/access-policy.js';
import { generateGrants, type GrantTable } from '../src/safety/grants.js';
import type { DatabaseAdapter, TableSchema } from '../src/core/types/index.js';

function table(name: string, columns: string[], schema?: string): GrantTable {
  const definition: TableSchema = {
    table: { name },
    columns: columns.map((column) => ({
      name: column,
      dataType: 'text',
      nullable: true,
      defaultValue: null,
      isPrimaryKey: false,
      isAutoIncrement: false,
    })),
  };
  return { schema, definition };
}

const tables = [
  table('orders', ['id', 'total']),
  table('users', ['id', 'name', 'email', 'password_hash']),
  table('payments', ['id', 'card']),
];

const policy = AccessPolicy.compile({ deny: ['payments', 'users.email', 'users.password_hash'] });

describe('generateGrants (MySQL)', () => {
  const script = generateGrants({ dialect: 'mysql', database: 'shop', user: 'dbask_ro', host: '%', tables, policy });

  it('creates the user with a placeholder password', () => {
    expect(script.sql).toContain("CREATE USER 'dbask_ro'@'%' IDENTIFIED BY '<choose-a-password>';");
  });

  it('grants whole tables when every column is visible, and columns otherwise', () => {
    expect(script.sql).toContain("GRANT SELECT ON `shop`.`orders` TO 'dbask_ro'@'%';");
    expect(script.sql).toContain("GRANT SELECT (`id`, `name`) ON `shop`.`users` TO 'dbask_ro'@'%';");
  });

  it('never mentions hidden columns in a grant, and skips hidden tables', () => {
    const grantLines = script.sql.split('\n').filter((line) => line.startsWith('GRANT'));
    expect(grantLines.join('\n')).not.toMatch(/email|password_hash|payments/);
    expect(script.skipped).toEqual(['payments (hidden by the policy)']);
    expect(script.granted).toBe(2);
  });
});

describe('generateGrants (PostgreSQL)', () => {
  const pgTables = [table('orders', ['id', 'total'], 'public'), table('users', ['id', 'email'], 'app')];
  const script = generateGrants({
    dialect: 'postgres',
    database: 'shop',
    user: 'dbask_ro',
    host: '%',
    tables: pgTables,
    policy: AccessPolicy.compile({ deny: ['users.email'] }),
  });

  it('creates a login role, allows the database and each schema', () => {
    expect(script.sql).toContain('CREATE ROLE "dbask_ro" LOGIN PASSWORD \'<choose-a-password>\';');
    expect(script.sql).toContain('GRANT CONNECT ON DATABASE "shop" TO "dbask_ro";');
    expect(script.sql).toContain('GRANT USAGE ON SCHEMA "app" TO "dbask_ro";');
    expect(script.sql).toContain('GRANT USAGE ON SCHEMA "public" TO "dbask_ro";');
  });

  it('qualifies tables by schema and grants columns where needed', () => {
    expect(script.sql).toContain('GRANT SELECT ON "public"."orders" TO "dbask_ro";');
    expect(script.sql).toContain('GRANT SELECT ("id") ON "app"."users" TO "dbask_ro";');
  });
});

describe('generateGrants edge cases', () => {
  it('does not repeat the schema when the adapter reports "schema.name"', () => {
    const script = generateGrants({
      dialect: 'postgres',
      database: 'shop',
      user: 'dbask_ro',
      host: '%',
      tables: [table('app.notes', ['id', 'secret'], 'app')],
      policy: AccessPolicy.compile({ deny: ['notes.secret'] }),
    });
    expect(script.sql).toContain('GRANT SELECT ("id") ON "app"."notes" TO "dbask_ro";');
    expect(script.sql).not.toContain('app.notes"');
  });

  it('skips a table whose every column is hidden', () => {
    const script = generateGrants({
      dialect: 'mysql',
      database: 'shop',
      user: 'dbask_ro',
      host: '%',
      tables: [table('secrets', ['a', 'b'])],
      policy: AccessPolicy.compile({ deny: ['secrets.*'] }),
    });
    expect(script.granted).toBe(0);
    expect(script.skipped).toEqual(['secrets (every column is hidden)']);
  });

  it('honours an allow list', () => {
    const script = generateGrants({
      dialect: 'mysql',
      database: 'shop',
      user: 'dbask_ro',
      host: '%',
      tables,
      policy: AccessPolicy.compile({ allow: ['orders', 'users.id'] }),
    });
    expect(script.sql).toContain('GRANT SELECT ON `shop`.`orders`');
    expect(script.sql).toContain('GRANT SELECT (`id`) ON `shop`.`users`');
    expect(script.sql).not.toContain('payments`');
  });

  it('says so when no policy is set', () => {
    const script = generateGrants({ dialect: 'mysql', database: 'shop', user: 'u', host: '%', tables, policy: AccessPolicy.none });
    expect(script.sql).toContain('No access policy is set');
    expect(script.granted).toBe(3);
  });

  it('escapes identifiers with quote characters', () => {
    const script = generateGrants({
      dialect: 'postgres',
      database: 'sh"op',
      user: 'dbask_ro',
      host: '%',
      tables: [table('we"ird', ['a'], 'public')],
      policy: AccessPolicy.none,
    });
    expect(script.sql).toContain('"sh""op"');
    expect(script.sql).toContain('"we""ird"');
  });
});

describe('parseGrantsArgs', () => {
  it('defaults to dbask_ro@%', () => {
    expect(parseGrantsArgs([])).toEqual({ user: 'dbask_ro', host: '%' });
  });

  it('accepts --user and --host in both forms', () => {
    expect(parseGrantsArgs(['--user', 'reader', '--host=10.0.0.%'])).toEqual({ user: 'reader', host: '10.0.0.%' });
  });

  it('rejects unsafe names and unknown options', () => {
    expect(() => parseGrantsArgs(['--user', "x'; DROP USER y; --"])).toThrow(/Invalid account name/);
    expect(() => parseGrantsArgs(['--host', "a'b"])).toThrow(/Invalid host/);
    expect(() => parseGrantsArgs(['--user'])).toThrow(/needs a value/);
    expect(() => parseGrantsArgs(['--force'])).toThrow(/Unknown option/);
  });

  it('is routed by the CLI', () => {
    expect(parseCli(['grants', '--user', 'x'])).toEqual({ kind: 'grants', args: ['--user', 'x'] });
  });
});

describe('buildGrantScript', () => {
  it('reads the schema, applies the policy and closes the database', async () => {
    let closed = false;
    const schemas: Record<string, TableSchema> = Object.fromEntries(
      tables.map((entry) => [entry.definition.table.name, entry.definition]),
    );
    const database: DatabaseAdapter = {
      dialect: 'mysql',
      async listTables() { return tables.map((entry) => ({ name: entry.definition.table.name })); },
      async describeTable(name) { return schemas[name]!; },
      async getRelationships() { return []; },
      async executeQuery() { throw new Error('grants must not run queries'); },
      async explainQuery() { throw new Error('grants must not run queries'); },
      async close() { closed = true; },
    };
    const deps = {
      loadDatabaseConfig: () => ({ database: { driver: 'mysql', name: 'shop' } }),
      createDatabase: () => database,
      loadAccessPolicy: () => policy,
    } as unknown as GrantsDependencies;

    const script = await buildGrantScript({ user: 'dbask_ro', host: '%' }, deps);

    expect(script.sql).toContain("GRANT SELECT (`id`, `name`) ON `shop`.`users`");
    expect(closed).toBe(true);
  });

  it('stops when the policy cannot be loaded', async () => {
    const deps = {
      loadDatabaseConfig: () => ({ database: { driver: 'mysql', name: 'shop' } }),
      createDatabase: () => { throw new Error('should not connect'); },
      loadAccessPolicy: () => { throw new Error('Cannot read DBASK_POLICY_FILE'); },
    } as unknown as GrantsDependencies;

    await expect(buildGrantScript({ user: 'dbask_ro', host: '%' }, deps)).rejects.toThrow(/DBASK_POLICY_FILE/);
  });
});

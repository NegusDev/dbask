import { loadDatabaseConfig } from '../config/config.js';
import { createDatabaseAdapter, isSupportedDriver } from '../database/factory.js';
import type { DatabaseAdapter } from '../core/types/index.js';
import { AccessPolicy, loadAccessPolicy } from '../safety/access-policy.js';
import {
  generateGrants,
  validateAccountHost,
  validateAccountName,
  type GrantScript,
  type GrantTable,
} from '../safety/grants.js';

type DatabaseSettings = ReturnType<typeof loadDatabaseConfig>;

export interface GrantsOptions {
  user: string;
  host: string;
}

export interface GrantsDependencies {
  loadDatabaseConfig: () => DatabaseSettings;
  createDatabase: (config: DatabaseSettings['database']) => DatabaseAdapter;
  loadAccessPolicy: () => AccessPolicy;
}

const defaultDependencies: GrantsDependencies = {
  loadDatabaseConfig: () => loadDatabaseConfig(),
  createDatabase: (config) => createDatabaseAdapter(config),
  loadAccessPolicy: () => loadAccessPolicy(),
};

export function parseGrantsArgs(args: string[]): GrantsOptions {
  const options: GrantsOptions = { user: 'dbask_ro', host: '%' };

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] ?? '';
    const takeValue = (name: string): string => {
      if (arg === name) {
        const value = args[++i];
        if (value === undefined) throw new Error(`${name} needs a value.`);
        return value;
      }
      return arg.slice(name.length + 1);
    };

    if (arg === '--user' || arg.startsWith('--user=')) {
      options.user = validateAccountName(takeValue('--user'));
    } else if (arg === '--host' || arg.startsWith('--host=')) {
      options.host = validateAccountHost(takeValue('--host'));
    } else {
      throw new Error(`Unknown option for grants: ${arg}`);
    }
  }

  return options;
}

/** Reads the schema through the configured account and builds the GRANT script. Runs nothing else. */
export async function buildGrantScript(
  options: GrantsOptions,
  deps: GrantsDependencies = defaultDependencies,
): Promise<GrantScript> {
  const config = deps.loadDatabaseConfig();
  const policy = deps.loadAccessPolicy();

  if (!isSupportedDriver(config.database.driver)) {
    throw new Error(`DB_DRIVER=${config.database.driver} is not implemented yet. Supported: mysql, postgres.`);
  }
  if (!config.database.name) throw new Error('DB_NAME must be set.');

  const database = deps.createDatabase(config.database);

  try {
    const infos = await database.listTables();
    const tables: GrantTable[] = [];

    for (const info of infos) {
      const qualified = info.schema && info.name.includes('.') ? info.name : info.schema ? `${info.schema}.${info.name}` : info.name;
      tables.push({ schema: info.schema, definition: await database.describeTable(qualified) });
    }

    return generateGrants({
      dialect: database.dialect === 'postgres' ? 'postgres' : 'mysql',
      database: config.database.name,
      user: options.user,
      host: options.host,
      tables,
      policy,
    });
  } finally {
    await database.close?.();
  }
}

export async function runGrants(args: string[]): Promise<void> {
  const options = parseGrantsArgs(args);
  const script = await buildGrantScript(options);

  // The SQL goes to stdout so it can be piped to a file; the summary goes to stderr.
  process.stdout.write(script.sql);
  console.error(
    `dbask grants: ${script.granted} table${script.granted === 1 ? '' : 's'} granted, ${script.skipped.length} left out. Nothing was run.`,
  );
}

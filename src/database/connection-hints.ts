import type { DatabaseAdapter, DatabaseSslMode } from '../core/types/index.js';

const NEEDS_ENCRYPTION =
  /insecure|sslmode|no encryption|secure_transport|ssl\/tls required|\bssl\b[^.]*\brequired|\brequire[sd]?\b[^.]*\b(ssl|tls|encrypt)/i;
const CERTIFICATE_PROBLEM =
  /self[- ]signed|unable to verify|certificate|CERT_|hostname\/ip does not match/i;

/**
 * Adds a next step to a connection error that is really a TLS setting.
 * The model relays error messages to the user, so the message should say which
 * dbask setting to change. (A server that says "try sslmode=require" otherwise
 * sends people looking for a connection string that dbask does not read.)
 */
export function connectionHint(message: string, ssl: DatabaseSslMode | undefined): string | undefined {
  if ((ssl === undefined || ssl === 'disable') && NEEDS_ENCRYPTION.test(message)) {
    return 'The server requires an encrypted connection. Set DB_SSL=require in the environment dbask runs in (or add ?sslmode=require to DATABASE_URL).';
  }
  if (ssl === 'verify-full' && CERTIFICATE_PROBLEM.test(message)) {
    return 'The server certificate could not be verified. Set NODE_EXTRA_CA_CERTS to the CA file that signed it, or use DB_SSL=require to encrypt without verifying.';
  }
  return undefined;
}

function withHint(error: unknown, ssl: DatabaseSslMode | undefined): unknown {
  if (!(error instanceof Error)) return error;
  const hint = connectionHint(error.message, ssl);
  if (!hint || error.message.includes(hint)) return error;
  return new Error(`${error.message}. ${hint}`, { cause: error });
}

/** Wraps an adapter so connection errors carry a hint about the TLS setting. */
export function withConnectionHints(adapter: DatabaseAdapter, ssl: DatabaseSslMode | undefined): DatabaseAdapter {
  const wrap = <A extends unknown[], R>(call: (...args: A) => Promise<R>) =>
    async (...args: A): Promise<R> => {
      try {
        return await call(...args);
      } catch (error) {
        throw withHint(error, ssl);
      }
    };

  return {
    dialect: adapter.dialect,
    listTables: wrap(() => adapter.listTables()),
    describeTable: wrap((table: string) => adapter.describeTable(table)),
    getRelationships: wrap((table?: string) => adapter.getRelationships(table)),
    executeQuery: wrap((sql: string, options?: Parameters<DatabaseAdapter['executeQuery']>[1]) =>
      adapter.executeQuery(sql, options),
    ),
    explainQuery: wrap((sql: string) => adapter.explainQuery(sql)),
    ...(adapter.close ? { close: () => adapter.close!() } : {}),
  };
}

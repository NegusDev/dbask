import mysql, {
  type ConnectionOptions,
  type Pool,
  type PoolConnection,
  type PoolOptions,
  type RowDataPacket,
} from 'mysql2/promise';
import type { Readable } from 'node:stream';
import type {
  ColumnInfo,
  DatabaseAdapter,
  DatabaseSslMode,
  QueryExecutionOptions,
  QueryPlan,
  QueryResult,
  RelationshipInfo,
  TableInfo,
  TableSchema,
} from '../../core/types/index.js';
import { RowCollector } from '../result-limits.js';

export interface MySqlAdapterConfig {
  host: string;
  port: number;
  database: string;
  user: string;
  password: string;
  connectionLimit?: number;
  /**
   * TLS mode. `require` encrypts without verifying the server certificate;
   * `verify-full` also verifies it. Defaults to `disable`.
   */
  ssl?: DatabaseSslMode;
}

/** Maps information_schema TABLE_TYPE to the kind shown to the model. */
function relationKind(tableType: unknown): 'table' | 'view' {
  return tableType === 'VIEW' ? 'view' : 'table';
}

/** How long a cancelled query may take to report back before its connection is dropped. */
const KILL_GRACE_MS = 3_000;

/**
 * The driver's callback-style connection, which the promise wrapper holds as
 * `.connection` and its types do not describe. Only a query can be streamed
 * from it.
 */
interface StreamingConnection {
  query(sql: string): { stream(): Readable };
}

/** What a statement gets to work with while it runs on a held connection. */
interface StatementRun {
  connection: PoolConnection;
  /** Throws the connection away (and cancels the statement) instead of returning it to the pool. */
  discardConnection(): void;
}

export class MySqlAdapter implements DatabaseAdapter {
  readonly dialect = 'mysql' as const;
  private readonly pool: Pool;
  /** Used to open the short-lived connection that cancels a timed-out query. */
  private readonly connectionOptions: ConnectionOptions;

  constructor(config: MySqlAdapterConfig) {
    const connectionOptions: ConnectionOptions = {
      host: config.host,
      port: config.port,
      database: config.database,
      user: config.user,
      password: config.password,
      dateStrings: true,
    };

    if (config.ssl === 'require') {
      connectionOptions.ssl = { rejectUnauthorized: false };
    } else if (config.ssl === 'verify-full') {
      connectionOptions.ssl = { rejectUnauthorized: true };
    }

    const poolOptions: PoolOptions = {
      ...connectionOptions,
      connectionLimit: config.connectionLimit ?? 5,
      waitForConnections: true,
      enableKeepAlive: true,
    };

    this.connectionOptions = connectionOptions;
    this.pool = mysql.createPool(poolOptions);
  }

  async listTables(): Promise<TableInfo[]> {
    const [rows] = await this.pool.query<RowDataPacket[]>(
      `
      SELECT TABLE_NAME AS table_name, TABLE_TYPE AS table_type
      FROM information_schema.TABLES
      WHERE TABLE_SCHEMA = DATABASE()
        AND TABLE_TYPE IN ('BASE TABLE', 'SYSTEM VERSIONED', 'VIEW')
      ORDER BY TABLE_NAME ASC
      `,
    );

    return rows.map((row) => ({
      name: String(row.table_name),
      kind: relationKind(row.table_type),
    }));
  }

  async describeTable(table: string): Promise<TableSchema> {
    const [rows] = await this.pool.execute<RowDataPacket[]>(
      `
      SELECT
        c.COLUMN_NAME AS column_name,
        c.DATA_TYPE AS data_type,
        c.IS_NULLABLE AS is_nullable,
        c.COLUMN_DEFAULT AS column_default,
        c.COLUMN_KEY AS column_key,
        c.EXTRA AS extra,
        t.TABLE_TYPE AS table_type
      FROM information_schema.COLUMNS c
      JOIN information_schema.TABLES t
        ON t.TABLE_SCHEMA = c.TABLE_SCHEMA
       AND t.TABLE_NAME = c.TABLE_NAME
      WHERE c.TABLE_SCHEMA = DATABASE()
        AND c.TABLE_NAME = ?
      ORDER BY c.ORDINAL_POSITION ASC
      `,
      [table],
    );

    if (rows.length === 0) {
      throw new Error(`Table "${table}" was not found in the current database.`);
    }

    const columns: ColumnInfo[] = rows.map((row) => ({
      name: String(row.column_name),
      dataType: String(row.data_type),
      nullable: row.is_nullable === 'YES',
      defaultValue: row.column_default,
      isPrimaryKey: row.column_key === 'PRI',
      isAutoIncrement: String(row.extra ?? '').toLowerCase().includes('auto_increment'),
    }));

    return {
      table: { name: table, kind: relationKind(rows[0]?.table_type) },
      columns,
    };
  }

  async getRelationships(table?: string): Promise<RelationshipInfo[]> {
    const conditions = [
      'TABLE_SCHEMA = DATABASE()',
      'REFERENCED_TABLE_SCHEMA = DATABASE()',
    ];
    const params: string[] = [];

    if (table) {
      conditions.push('TABLE_NAME = ?');
      params.push(table);
    }

    const [rows] = await this.pool.execute<RowDataPacket[]>(
      `
      SELECT
        TABLE_NAME AS table_name,
        COLUMN_NAME AS column_name,
        REFERENCED_TABLE_NAME AS referenced_table,
        REFERENCED_COLUMN_NAME AS referenced_column,
        CONSTRAINT_NAME AS constraint_name
      FROM information_schema.KEY_COLUMN_USAGE
      WHERE ${conditions.join(' AND ')}
        AND REFERENCED_TABLE_NAME IS NOT NULL
      ORDER BY TABLE_NAME ASC, COLUMN_NAME ASC
      `,
      params,
    );

    return rows.map((row) => ({
      table: String(row.table_name),
      column: String(row.column_name),
      referencedTable: String(row.referenced_table),
      referencedColumn: String(row.referenced_column),
      constraintName: String(row.constraint_name),
    }));
  }

  async executeQuery(sql: string, options: QueryExecutionOptions = {}): Promise<QueryResult> {
    const maxRows = options.maxRows ?? 500;
    const timeoutMs = options.timeoutMs ?? 10_000;
    const maxResultBytes = options.maxResultBytes ?? 1_048_576;
    const startedAt = performance.now();

    const { rows, truncated } = await this.queryWithTimeout(timeoutMs, (run) =>
      this.readRows(run, sql, maxRows, maxResultBytes),
    );

    return {
      rows,
      rowCount: rows.length,
      executionTimeMs: Math.round(performance.now() - startedAt),
      truncated,
    };
  }

  async explainQuery(sql: string): Promise<QueryPlan> {
    const rows = await this.queryWithTimeout(10_000, async ({ connection }) => {
      const [result] = await connection.query(`EXPLAIN ${sql}`);
      return result;
    });

    return {
      sql,
      plan: rows,
    };
  }

  /**
   * Reads a result row by row and stops as soon as the row or byte limit is
   * reached, so a huge result never has to fit in memory. (The driver otherwise
   * loads every row before returning, and the limits would only apply after
   * that.) MySQL has no cursor to fetch from, so the server keeps sending rows;
   * once we stop reading, the connection is thrown away and the statement is
   * cancelled from a second connection.
   */
  private readRows(
    run: StatementRun,
    sql: string,
    maxRows: number,
    maxBytes: number,
  ): Promise<{ rows: Record<string, unknown>[]; truncated: boolean }> {
    const collector = new RowCollector(maxRows, maxBytes);

    return new Promise((resolve, reject) => {
      const stream = (run.connection.connection as unknown as StreamingConnection).query(sql).stream();
      let settled = false;

      const finish = (error?: Error): void => {
        if (settled) return;
        settled = true;
        if (error) reject(error);
        else resolve({ rows: collector.rows, truncated: collector.truncated });
      };

      stream.on('data', (row: Record<string, unknown>) => {
        if (settled) return;
        if (collector.add({ ...row })) {
          // Full. Whatever the server still has to send is not read.
          settled = true;
          stream.destroy();
          run.discardConnection();
          resolve({ rows: collector.rows, truncated: true });
        }
      });
      stream.on('error', (error: Error) => finish(error));
      stream.on('end', () => finish());
      stream.on('close', () => finish(new Error('The connection closed before the result was complete.')));
    });
  }

  /**
   * Runs one statement and cancels it on the server when `timeoutMs` passes.
   *
   * The mysql2 `timeout` option only stops waiting on the client: the server
   * keeps running the query and the pooled connection stays busy until it
   * finishes, so a few slow queries could stall the whole adapter. Here the
   * statement runs on a connection we hold, and when the timer fires a second
   * connection sends `KILL QUERY` for it (a user may always kill their own
   * statements). If that fails, or the cancelled query does not report back
   * within a few seconds, the held connection is destroyed so the pool can
   * replace it and the caller still gets the timeout error; the server may
   * then finish the query on its own.
   *
   * The session is set READ ONLY and the statement runs inside `START
   * TRANSACTION READ ONLY`, rolled back afterwards, so writes and DDL are
   * refused by the server (error 1792), as on PostgreSQL. A read-only database
   * account is still recommended.
   */
  private async queryWithTimeout<T>(timeoutMs: number, work: (run: StatementRun) => Promise<T>): Promise<T> {
    const connection = await this.pool.getConnection();
    const threadId = connection.threadId;

    // Everything runs in a READ ONLY transaction (always rolled back), so the
    // server itself refuses writes even if the SQL validator misses one. The
    // session-level setting is needed too: DDL (TRUNCATE, DROP, ALTER, RENAME)
    // commits implicitly and is not stopped by a transaction-level READ ONLY.
    try {
      await connection.query('SET SESSION TRANSACTION READ ONLY');
      await connection.query('START TRANSACTION READ ONLY');
    } catch (error) {
      connection.destroy();
      throw error;
    }

    const timeoutError = (cause?: unknown): Error =>
      new Error(`Query timed out after ${timeoutMs} ms and was cancelled.`, { cause });

    let timedOut = false;
    let destroyed = false;
    let kill: Promise<void> | undefined;
    let giveUp: ((error: Error) => void) | undefined;
    let backstop: NodeJS.Timeout | undefined;

    const abandon = (): void => {
      if (destroyed) return;
      destroyed = true;
      connection.destroy();
      giveUp?.(timeoutError());
    };

    // Used when we stop reading a result early: the connection still has unread
    // rows queued, so it must not go back to the pool.
    const discardConnection = (): void => {
      if (destroyed) return;
      destroyed = true;
      connection.destroy();
      // The server stops on its own once it cannot write; this makes it prompt.
      this.killQuery(threadId).catch(() => undefined);
    };

    const abandoned = new Promise<never>((_, reject) => {
      giveUp = reject;
    });
    abandoned.catch(() => undefined);

    const timer = setTimeout(() => {
      timedOut = true;
      kill = this.killQuery(threadId).catch(abandon);
      backstop = setTimeout(abandon, KILL_GRACE_MS);
    }, timeoutMs);

    const statement = work({ connection, discardConnection });
    // If we stop waiting for it, its eventual failure must not go unhandled.
    statement.catch(() => undefined);

    try {
      const result = await Promise.race([statement, abandoned]);
      // MySQL 8 answers an interrupted SLEEP() with a normal result rather than
      // an error, so a result that arrives after the timeout fired is not valid.
      if (timedOut) throw timeoutError();
      return result;
    } catch (error) {
      if (timedOut) throw error instanceof Error && error.message.startsWith('Query timed out') ? error : timeoutError(error);
      throw error;
    } finally {
      clearTimeout(timer);
      clearTimeout(backstop);
      // Let a kill that is still in flight finish before the connection goes
      // back to the pool, or it could cancel the next query that reuses it.
      await kill;
      if (!destroyed) {
        try {
          await connection.query('ROLLBACK');
          connection.release();
        } catch {
          // A connection we cannot reset must not go back to the pool.
          connection.destroy();
        }
      }
    }
  }

  /** Cancels the statement running on `threadId` from a separate connection. */
  private async killQuery(threadId: number): Promise<void> {
    const killer = await mysql.createConnection({ ...this.connectionOptions, connectTimeout: 3_000 });

    try {
      await killer.query(`KILL QUERY ${Number(threadId)}`);
    } finally {
      await killer.end().catch(() => killer.destroy());
    }
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}

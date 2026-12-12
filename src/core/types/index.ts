/**
 * Shared domain types. These types deliberately do not depend on a provider,
 * database driver, CLI framework, or HTTP framework.
 */

export type SqlDialect = 'mysql' | 'postgres' | 'sqlite';

/** @experimental Part of the provider layer; may change in any release. */
export interface ModelRequest {
  system?: string;
  prompt: string;
  tools?: unknown;
  temperature?: number;
  maxSteps?: number;
}

/** @experimental Part of the provider layer; may change in any release. */
export interface ModelResponse {
  text: string;
  raw?: unknown;
  steps?: number;
  toolCalls?: number;
}

/** @experimental Part of the provider layer; may change in any release. */
export interface ModelProvider {
  readonly name: string;
  generate(request: ModelRequest): Promise<ModelResponse>;
}

export interface TableInfo {
  name: string;
  schema?: string;
  /**
   * What the relation is. Set by the built-in adapters; absent means a table.
   * PostgreSQL also reports `materialized_view`.
   *
   * @experimental May change in any release.
   */
  kind?: 'table' | 'view' | 'materialized_view';
}

export interface ColumnInfo {
  name: string;
  dataType: string;
  nullable: boolean;
  defaultValue?: unknown;
  isPrimaryKey: boolean;
  isAutoIncrement: boolean;
}

export interface TableSchema {
  table: TableInfo;
  columns: ColumnInfo[];
}

export interface RelationshipInfo {
  table: string;
  column: string;
  referencedTable: string;
  referencedColumn: string;
  constraintName?: string;
}

export interface QueryResult {
  rows: Record<string, unknown>[];
  rowCount: number;
  executionTimeMs: number;
  /**
   * True when more rows were available than were returned, because the row or
   * result-size limit was reached. Answers computed from a truncated result
   * (counts, sums, "all of ...") are incomplete.
   */
  truncated?: boolean;
}

/** TLS behavior for database connections. Mirrors libpq's sslmode names. */
export type DatabaseSslMode = 'disable' | 'require' | 'verify-full';

/**
 * The database's EXPLAIN output for a query (what `DatabaseAdapter.explainQuery`
 * returns). Not to be confused with `StructuredQueryPlan`, the plan a model
 * submits before running SQL.
 */
export interface QueryPlan {
  sql: string;
  plan: unknown;
}

export interface DatabaseAdapter {
  readonly dialect: SqlDialect;
  listTables(): Promise<TableInfo[]>;
  describeTable(table: string): Promise<TableSchema>;
  getRelationships(table?: string): Promise<RelationshipInfo[]>;
  executeQuery(sql: string, options?: QueryExecutionOptions): Promise<QueryResult>;
  explainQuery(sql: string): Promise<QueryPlan>;
  close?(): Promise<void>;
}

export interface QueryExecutionOptions {
  maxRows?: number;
  timeoutMs?: number;
  maxResultBytes?: number;
}

export interface SqlSafetyPolicy {
  readOnly: boolean;
  maxRows: number;
  queryTimeoutMs: number;
  maxResultBytes: number;
}

export interface ToolContext {
  database: DatabaseAdapter;
  safety: SqlSafetyPolicy;
  /** @experimental Follows `SchemaCache`. */
  schemaCache?: import('../../schema/cache.js').SchemaCache;
  /** @experimental Hides tables and columns from the model. Omit to hide nothing. */
  accessPolicy?: import('../../safety/access-policy.js').AccessPolicy;
  /** @experimental Records each tool call. Omit to record nothing. */
  audit?: import('../../audit/audit-log.js').AuditContext;
}

export interface DatabaseContext {
  content?: string;
  source?: string;
}

/**
 * What a database tool returns to the agent.
 *
 * @experimental May change in any release.
 */
export interface SqlToolResult {
  success: boolean;
  data?: unknown;
  error?: string;
  /**
     * True when the database adapter was actually called.
     * False when SQL was rejected before database execution.
     */
  executionAttempted?: boolean;
  /** @experimental Why the call failed, when the tool knows. Used by the audit log. */
  reason?: import('../../audit/audit-log.js').ToolFailureReason;
}

/**
 * Public SDK entry point for dbask.
 *
 * Keep this file as the supported import surface. Consumers should not need to
 * import implementation files from internal src/ paths.
 *
 * Every export is either stable or experimental (marked `@experimental` in its
 * documentation). tests/public-api.test.ts lists both tiers and fails when an
 * export is added, removed or moved without updating them; docs/guide/sdk.md
 * ("SDK stability") explains what each tier promises.
 */

export { Agent } from './core/agent/index.js';
export type {
  AgentOptions,
  AgentResult,
  PlanStats,
  ResponseMode,
} from './core/agent/agent.js';
export type { StructuredQueryPlan } from './core/agent/query-plan.js';
export type {
  AgentObserver,
  AgentToolEvent,
} from './core/agent/observability.js';

export type { AiProvider } from './ai/provider.js';
export { SdkAiProvider } from './ai/sdk-provider.js';
export { createAiProvider } from './ai/factory.js';

export { loadConfig } from './config/config.js';
export type { AppConfig, AiProviderName } from './config/config.js';

export { MySqlAdapter, PostgresAdapter, createDatabaseAdapter } from './database/index.js';
export type {
  MySqlAdapterConfig,
  PostgresAdapterConfig,
  DatabaseConnectionConfig,
  DatabaseAdapter,
} from './database/index.js';

export type {
  ColumnInfo,
  DatabaseContext,
  ModelProvider,
  ModelRequest,
  ModelResponse,
  QueryExecutionOptions,
  QueryPlan,
  QueryResult,
  RelationshipInfo,
  SqlDialect,
  SqlSafetyPolicy,
  SqlToolResult,
  TableInfo,
  TableSchema,
  ToolContext,
} from './core/types/index.js';

export { SchemaCache } from './schema/cache.js';

export { AuditLogError, JsonlAuditLog, createAuditContext } from './audit/audit-log.js';
export type {
  AuditContext,
  AuditEvent,
  AuditInterface,
  AuditSink,
  ToolFailureReason,
} from './audit/audit-log.js';

export { AccessPolicy, loadAccessPolicy } from './safety/access-policy.js';
export type { AccessPolicyConfig } from './safety/access-policy.js';

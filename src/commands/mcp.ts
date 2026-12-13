import { createRequire } from 'node:module';
import { loadDatabaseConfig } from '../config/config.js';
import { contextOptionsFromEnv, loadDatabaseContext, missingContextMessage } from '../context/db-context.js';
import { openAuditLogFromEnv } from '../audit/audit-log.js';
import { createDatabaseAdapter } from '../database/index.js';
import { loadAccessPolicy } from '../safety/access-policy.js';
import { SchemaCache } from '../schema/cache.js';

/**
 * `dbask mcp`: serves the database tools over MCP on stdio.
 *
 * stdout is the protocol channel, so nothing else may write to it. Anything a
 * dependency prints with console.log is redirected to stderr, and the MCP SDK
 * is loaded here, not at start-up, so ordinary CLI runs never pay for it.
 */
export async function runMcp(env: NodeJS.ProcessEnv = process.env): Promise<void> {
  console.log = (...args: unknown[]): void => console.error(...args);
  console.info = console.log;

  const { createDbaskMcpServer } = await import('../mcp/server.js');
  const { StdioServerTransport } = await import('@modelcontextprotocol/sdk/server/stdio.js');

  const settings = loadDatabaseConfig(env);
  // A policy that cannot be read stops the server: it must never mean "no policy".
  const accessPolicy = loadAccessPolicy(env);
  // A log that was asked for but cannot be written stops the server.
  const audit = await openAuditLogFromEnv(env, 'mcp');
  const database = createDatabaseAdapter(settings.database);
  const schemaCache = new SchemaCache({ ttlMs: settings.schema.cacheTtlMs });

  // The business context is sent to whichever AI app connects, so it is opt-in.
  let businessContext: string | undefined;
  if (env.DBASK_MCP_CONTEXT === 'on') {
    const options = contextOptionsFromEnv(env);
    // A path set in DBASK_CONTEXT_FILE that cannot be read stops the server, like the policy file.
    const context = await loadDatabaseContext(options);
    businessContext = context.content;

    // Asked for but not there is a configuration mistake, not something to run without:
    // the model would answer with less context and nobody would know why.
    if (!businessContext) throw new Error(missingContextMessage());

    // stdout carries the protocol, so this goes to stderr, where clients show server logs.
    console.error(`dbask mcp: business context loaded from ${context.source}.`);
  }

  const version = createRequire(import.meta.url)('../../package.json').version as string;
  const server = createDbaskMcpServer({
    database,
    safety: settings.safety,
    schemaCache,
    accessPolicy,
    businessContext,
    audit,
    version,
  });

  let closing = false;
  const shutdown = async (code: number): Promise<void> => {
    if (closing) return;
    closing = true;
    await server.close().catch(() => undefined);
    await database.close?.().catch(() => undefined);
    await audit?.sink.close?.().catch(() => undefined);
    process.exit(code);
  };

  process.once('SIGINT', () => void shutdown(0));
  process.once('SIGTERM', () => void shutdown(0));
  // The client closed our stdin: it is gone.
  process.stdin.once('end', () => void shutdown(0));

  await server.connect(new StdioServerTransport());
  console.error(
    `dbask mcp ready (${settings.database.driver}:${settings.database.name || 'unnamed'}${accessPolicy.isActive ? ', access policy on' : ''}${audit ? ', audit log on' : ''}${businessContext ? ', business context on' : ''})`,
  );
}

import {
  clip,
  shortId,
  stamp,
  type AuditContext,
  type ToolFailureReason,
} from '../../audit/audit-log.js';
import type { SqlToolResult, ToolContext } from '../types/index.js';
import { classifyDatabaseFailure } from './failure.js';

type Execute = (input: unknown, context: ToolContext) => Promise<SqlToolResult>;

const REJECTED: ReadonlySet<ToolFailureReason> = new Set(['validation', 'access_policy', 'invalid_input']);

/** The parts of a tool's input that belong in the log. Unknown fields are dropped. */
function loggedInput(tool: string, input: unknown): Record<string, unknown> {
  const fields = (input ?? {}) as Record<string, unknown>;

  switch (tool) {
    case 'execute_query':
    case 'explain_query':
      return { sql: clip(String(fields.sql ?? '')) };
    case 'describe_table':
      return { table: String(fields.table ?? '') };
    case 'describe_tables':
      return { tables: Array.isArray(fields.tables) ? fields.tables.map(String) : [] };
    case 'get_relationships':
      return fields.table ? { table: String(fields.table) } : {};
    default:
      return {};
  }
}

function describeFailure(result: SqlToolResult): { outcome: 'rejected' | 'error'; reason: ToolFailureReason } {
  const reason = result.reason ?? classifyDatabaseFailure(result.error);
  return { outcome: REJECTED.has(reason) ? 'rejected' : 'error', reason };
}

function auditFailure(message: string, executionAttempted: boolean): SqlToolResult {
  return { success: false, executionAttempted, reason: 'audit', error: message };
}

/**
 * Wraps a tool so that every call is written to the audit log: a `tool_start`
 * line before it runs and a `tool_end` line after. If the start line cannot be
 * written the tool does not run. If the end line cannot be written the result
 * is withheld, so nothing leaves dbask without a record.
 */
export function withAudit(tool: string, execute: Execute): Execute {
  return async (input, context) => {
    const audit: AuditContext | undefined = context.audit;
    if (!audit) return execute(input, context);

    const call = shortId('c');
    const startedAt = performance.now();

    try {
      await audit.sink.record(stamp(audit, { type: 'tool_start', call, tool, input: loggedInput(tool, input) }));
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      return auditFailure(
        `The audit log could not be written, so this call was not run. ${detail} Tell the user to check DBASK_AUDIT_LOG.`,
        false,
      );
    }

    const result = await execute(input, context);
    const data = result.data as { rowCount?: unknown; truncated?: unknown } | undefined;

    const body = result.success
      ? {
          outcome: 'ok' as const,
          ...(tool === 'execute_query' && typeof data?.rowCount === 'number' ? { row_count: data.rowCount } : {}),
          ...(tool === 'execute_query' && typeof data?.truncated === 'boolean' ? { truncated: data.truncated } : {}),
        }
      : { ...describeFailure(result), ...(result.error ? { error: clip(result.error) } : {}) };

    try {
      await audit.sink.record(
        stamp(audit, { type: 'tool_end', call, tool, duration_ms: Math.round(performance.now() - startedAt), ...body }),
      );
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      return auditFailure(
        `The call ran, but the audit log could not be written, so its result was withheld. ${detail} Tell the user to check DBASK_AUDIT_LOG.`,
        result.executionAttempted ?? true,
      );
    }

    return result;
  };
}

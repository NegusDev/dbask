import type { SqlToolResult, ToolContext } from '../types/index.js';
import { checkQueryAccess } from '../../safety/access-enforcement.js';
import { validateSql } from '../../safety/sql-validator.js';
import { schemaLookup } from './schema-lookup.js';

export interface ExecuteQueryInput {
  sql: string;
}

export async function executeQuery(
  input: ExecuteQueryInput,
  context: ToolContext,
): Promise<SqlToolResult> {
  const validation = validateSql(input.sql, context.safety, context.database.dialect);

  if (!validation.valid || !validation.sql) {
    return {
      success: false,
      executionAttempted: false,
      reason: 'validation',
      error: validation.reason ?? 'SQL query failed validation.',
    };
  }

  if (context.accessPolicy?.isActive) {
    const access = await checkQueryAccess(
      validation.sql,
      context.database.dialect,
      context.accessPolicy,
      schemaLookup(context),
    );
    if (!access.ok) {
      return { success: false, executionAttempted: false, reason: 'access_policy', error: access.reason };
    }
  }

  try {
    const result = await context.database.executeQuery(validation.sql, {
      maxRows: context.safety.maxRows,
      timeoutMs: context.safety.queryTimeoutMs,
      maxResultBytes: context.safety.maxResultBytes,
    });

    return {
      success: true,
      executionAttempted: true,
      data: result,
    };
  } catch (error) {
    return {
      success: false,
      executionAttempted: true,
      error: error instanceof Error ? error.message : 'Failed to execute query.',
    };
  }
}

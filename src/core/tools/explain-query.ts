import type { SqlToolResult, ToolContext } from '../types/index.js';
import { checkQueryAccess } from '../../safety/access-enforcement.js';
import { validateSql } from '../../safety/sql-validator.js';
import { schemaLookup } from './schema-lookup.js';

export interface ExplainQueryInput {
  sql: string;
}

/**
 * Produces a database query plan after passing the SQL through the harness
 * safety boundary.
 */
export async function explainQuery(
  input: ExplainQueryInput,
  context: ToolContext,
): Promise<SqlToolResult> {
  const validation = validateSql(input.sql, context.safety, context.database.dialect);

  if (!validation.valid || !validation.sql) {
    return {
      success: false,
      reason: 'validation',
      error: validation.reason ?? 'SQL query failed validation.',
    };
  }

  if (!/^(SELECT|WITH)\b/i.test(validation.sql)) {
    return {
      success: false,
      reason: 'validation',
      error: 'Only SELECT or WITH queries can be explained by this tool.',
    };
  }

  if (context.accessPolicy?.isActive) {
    const access = await checkQueryAccess(
      validation.sql,
      context.database.dialect,
      context.accessPolicy,
      schemaLookup(context),
    );
    if (!access.ok) return { success: false, reason: 'access_policy', error: access.reason };
  }

  try {
    const result = await context.database.explainQuery(validation.sql);

    return {
      success: true,
      data: result,
    };
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to explain query.',
    };
  }
}

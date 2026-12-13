import { hiddenTableMessage } from '../../safety/access-policy.js';
import type { SqlToolResult, ToolContext } from '../types/index.js';

export interface DescribeTableInput {
  table: string;
}

export async function describeTable(
  input: DescribeTableInput,
  context: ToolContext,
): Promise<SqlToolResult> {
  const table = input.table.trim();

  if (!table) {
    return {
      success: false,
      reason: 'invalid_input',
      error: 'Table name is required.',
    };
  }

  if (context.accessPolicy?.isTableHidden(table)) return tableHidden(table);

  try {
    const schema = context.schemaCache
      ? await context.schemaCache.describeTable(context.database, table)
      : await context.database.describeTable(table);

    return {
      success: true,
      data: context.accessPolicy ? context.accessPolicy.filterSchema(schema) : schema,
    };
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : `Failed to describe table "${table}".`,
    };
  }
}

/** Says plainly that the table is hidden, so the model can tell the user instead of guessing. */
export function tableHidden(table: string): SqlToolResult {
  return { success: false, reason: 'access_policy', error: hiddenTableMessage(table) };
}

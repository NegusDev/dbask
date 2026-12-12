import type { SqlToolResult, ToolContext } from '../types/index.js';
import { tableHidden } from './describe-table.js';

export interface DescribeTablesInput {
  tables: string[];
}

export async function describeTables(
  input: DescribeTablesInput,
  context: ToolContext,
): Promise<SqlToolResult> {
  const tables = [...new Set((input.tables ?? []).map((table) => table.trim()).filter(Boolean))];

  if (tables.length === 0) {
    return { success: false, reason: 'invalid_input', error: 'At least one table name is required.' };
  }

  if (tables.length > 10) {
    return { success: false, reason: 'invalid_input', error: 'A maximum of 10 tables can be described at once.' };
  }

  const hidden = tables.find((table) => context.accessPolicy?.isTableHidden(table));
  if (hidden) return tableHidden(hidden);

  try {
    const schemas = context.schemaCache
      ? await context.schemaCache.describeTables(context.database, tables)
      : await Promise.all(tables.map((table) => context.database.describeTable(table)));

    return {
      success: true,
      data: context.accessPolicy ? schemas.map((schema) => context.accessPolicy!.filterSchema(schema)) : schemas,
    };
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to describe tables.',
    };
  }
}

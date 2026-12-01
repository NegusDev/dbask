import type { SchemaLookup } from '../../safety/access-enforcement.js';
import type { ToolContext } from '../types/index.js';

/** Reads the schema through the cache when there is one. */
export function schemaLookup(context: ToolContext): SchemaLookup {
  const { database, schemaCache } = context;
  return {
    listTables: () => (schemaCache ? schemaCache.listTables(database) : database.listTables()),
    describeTable: (table) =>
      schemaCache ? schemaCache.describeTable(database, table) : database.describeTable(table),
  };
}

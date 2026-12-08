import type { SqlDialect, TableInfo, TableSchema } from '../core/types/index.js';
import { hiddenColumnMessage, hiddenTableMessage, type AccessPolicy } from './access-policy.js';
import { tokenizeSql, type SqlToken } from './sql-tokenizer.js';

/**
 * Checks a query against an access policy before it reaches the database.
 *
 * There is no SQL parser here, only the tokenizer, so the check is deliberately
 * conservative and fails closed. It rejects a query when it cannot be sure that
 * no hidden table or column is read. That means some harmless queries are
 * refused (a different table's column that has the same name as a hidden one,
 * for example). A false rejection costs the model one retry; a miss would leak
 * data.
 *
 * It is defense in depth, not a boundary. Anything that is not spelled out in
 * the query text is out of reach for it: views and stored functions that read
 * hidden data on their own. The database account is the real boundary.
 */

export interface SchemaLookup {
  listTables(): Promise<TableInfo[]>;
  describeTable(table: string): Promise<TableSchema>;
}

export type AccessCheck = { ok: true } | { ok: false; reason: string };

/** Schemas that list every table and column, hidden ones included. */
const CATALOG_SCHEMAS = new Set([
  'information_schema',
  'pg_catalog',
  'pg_toast',
  'performance_schema',
  'mysql',
  'sys',
]);

/** Words that can sit directly before a `*` that means "all columns". */
const STAR_PREFIX_WORDS = new Set([
  'SELECT',
  'DISTINCT',
  'ALL',
  'DISTINCTROW',
  'STRAIGHT_JOIN',
  'HIGH_PRIORITY',
  'SQL_CALC_FOUND_ROWS',
  'SQL_NO_CACHE',
  'SQL_SMALL_RESULT',
  'SQL_BIG_RESULT',
  'SQL_BUFFER_RESULT',
]);

/** Words that can sit directly after a `*` that means "all columns". */
const STAR_SUFFIX_WORDS = new Set(['FROM', 'UNION', 'INTERSECT', 'EXCEPT', 'INTO']);

const CLAUSE_WORDS = new Set([
  'SELECT',
  'FROM',
  'WHERE',
  'GROUP',
  'HAVING',
  'ORDER',
  'LIMIT',
  'OFFSET',
  'WINDOW',
  'ON',
  'USING',
  'UNION',
  'INTERSECT',
  'EXCEPT',
  'FETCH',
  'FOR',
  'QUALIFY',
]);

/** Words that cannot be a table alias. */
const NOT_AN_ALIAS = new Set([
  ...CLAUSE_WORDS,
  'AS',
  'JOIN',
  'INNER',
  'LEFT',
  'RIGHT',
  'FULL',
  'CROSS',
  'OUTER',
  'NATURAL',
  'LATERAL',
  'TABLESAMPLE',
  'USE',
  'FORCE',
  'IGNORE',
  'PARTITION',
  'STRAIGHT_JOIN',
]);

function identifier(token: SqlToken | undefined): string | undefined {
  if (!token) return undefined;
  if (token.type === 'word') return token.value.toLowerCase();
  if (token.type === 'quoted-identifier') return token.value.slice(1, -1).toLowerCase();
  return undefined;
}

function isPunct(token: SqlToken | undefined, value: string): boolean {
  return token?.type === 'punct' && token.value === value;
}

function isWord(token: SqlToken | undefined, value: string): boolean {
  return token?.type === 'word' && token.value === value;
}

function qualified(table: TableInfo): string {
  return table.schema ? `${table.schema}.${table.name}` : table.name;
}

/** Positions where a table name appears as a source, not as a value. */
function findFromItems(tokens: SqlToken[]): Set<number> {
  const positions = new Set<number>();
  const clauses: string[] = ['TOP'];

  tokens.forEach((token, index) => {
    const previous = tokens[index - 1];

    if (isPunct(token, '(')) {
      clauses.push('EXPR');
      return;
    }
    if (isPunct(token, ')')) {
      if (clauses.length > 1) clauses.pop();
      return;
    }

    if (token.type === 'word' && CLAUSE_WORDS.has(token.value)) {
      clauses[clauses.length - 1] = token.value;
      return;
    }
    if (isWord(token, 'JOIN')) {
      clauses[clauses.length - 1] = 'FROM';
      return;
    }

    if (
      isWord(previous, 'FROM') ||
      isWord(previous, 'JOIN') ||
      (isPunct(previous, ',') && clauses[clauses.length - 1] === 'FROM')
    ) {
      positions.add(index);
    }
  });

  return positions;
}

export async function checkQueryAccess(
  sql: string,
  dialect: SqlDialect,
  policy: AccessPolicy,
  lookup: SchemaLookup,
): Promise<AccessCheck> {
  if (!policy.isActive) return { ok: true };

  const { tokens, error } = tokenizeSql(sql, dialect);
  if (error) return { ok: false, reason: `Query cannot be checked against the access policy: ${error}` };

  const first = tokens[0];
  if (isWord(first, 'SHOW') || isWord(first, 'DESCRIBE') || isWord(first, 'DESC')) {
    return {
      ok: false,
      reason:
        'SHOW and DESCRIBE are blocked by the access policy because they list hidden tables and columns. Use the describe_table tool instead.',
    };
  }

  // System catalogs list hidden tables and columns by name.
  for (let i = 0; i < tokens.length; i += 1) {
    const name = identifier(tokens[i]);
    if (!name) continue;

    const next = tokens[i + 1];
    const catalog =
      (CATALOG_SCHEMAS.has(name) && isPunct(next, '.')) ||
      (dialect === 'postgres' && name.startsWith('pg_') && !isPunct(next, '('));

    if (catalog) {
      return {
        ok: false,
        reason: `System catalogs (${name}) are blocked by the access policy because they list hidden tables and columns. Use the list_tables and describe_table tools instead.`,
      };
    }
  }

  let known: TableInfo[];
  try {
    known = await lookup.listTables();
  } catch (error) {
    return { ok: false, reason: `Could not verify the access policy: ${message(error)}` };
  }

  const byName = new Map<string, TableInfo[]>();
  for (const table of known) {
    const key = table.name.toLowerCase();
    byName.set(key, [...(byName.get(key) ?? []), table]);
  }

  // Which known tables does the query name? A table cannot be read without
  // being named, so tokens that match no table name are not a concern.
  const mentioned = new Map<string, TableInfo[]>();
  for (const token of tokens) {
    const name = identifier(token);
    const tables = name ? byName.get(name) : undefined;
    if (name && tables) mentioned.set(name, tables);
  }

  const hiddenColumns = new Map<string, string>(); // column name (lower case) -> "table.column"
  const tablesWithHiddenColumns = new Set<string>();

  for (const [name, tables] of mentioned) {
    for (const table of tables) {
      if (policy.isTableHidden(table.name)) {
        return { ok: false, reason: hiddenTableMessage(table.name) };
      }

      let schema: TableSchema;
      try {
        schema = await lookup.describeTable(qualified(table));
      } catch (error) {
        return { ok: false, reason: `Could not verify the access policy: ${message(error)}` };
      }

      for (const column of schema.columns) {
        if (policy.isColumnHidden(table.name, column.name)) {
          hiddenColumns.set(column.name.toLowerCase(), `${table.name}.${column.name}`);
          tablesWithHiddenColumns.add(name);
        }
      }
    }
  }

  if (hiddenColumns.size === 0) return { ok: true };

  const hiddenTableList = [...tablesWithHiddenColumns].join(', ');

  for (const token of tokens) {
    const name = identifier(token);
    const column = name ? hiddenColumns.get(name) : undefined;
    if (column) {
      return {
        ok: false,
        reason: hiddenColumnMessage(column),
      };
    }
  }

  const listColumns = `List the columns you need instead (tables with unavailable columns: ${hiddenTableList}).`;

  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i]!;

    if (isWord(token, 'NATURAL')) {
      return {
        ok: false,
        reason: `NATURAL JOIN is blocked by the access policy because it joins on every shared column, hidden ones included. Join explicitly with ON. ${listColumns}`,
      };
    }

    if (isPunct(token, '*')) {
      const previous = tokens[i - 1];
      const next = tokens[i + 1];

      // COUNT(*) reads no column values.
      if (isPunct(previous, '(') && isPunct(next, ')')) continue;

      const selectsAll =
        isPunct(previous, '.') ||
        isPunct(previous, ',') ||
        (previous?.type === 'word' && STAR_PREFIX_WORDS.has(previous.value)) ||
        next === undefined ||
        isPunct(next, ',') ||
        isPunct(next, ')') ||
        isPunct(next, ';') ||
        (next.type === 'word' && STAR_SUFFIX_WORDS.has(next.value));

      if (selectsAll) {
        return { ok: false, reason: `SELECT * is blocked by the access policy because it would include hidden columns. ${listColumns}` };
      }
    }
  }

  // PostgreSQL can return a whole row from a table or alias name alone
  // (`SELECT users FROM users`, `to_jsonb(u)`), which includes hidden columns.
  if (dialect === 'postgres') {
    const fromItems = findFromItems(tokens);
    const rowNames = new Set(tablesWithHiddenColumns);
    const aliasPositions = new Set<number>();

    for (const index of fromItems) {
      const name = identifier(tokens[index]);
      if (!name || !tablesWithHiddenColumns.has(name)) continue;

      let aliasAt = index + 1;
      if (isWord(tokens[aliasAt], 'AS')) aliasAt += 1;

      const candidate = tokens[aliasAt];
      const alias = identifier(candidate);
      if (alias && !(candidate?.type === 'word' && NOT_AN_ALIAS.has(candidate.value))) {
        rowNames.add(alias);
        aliasPositions.add(aliasAt);
      }
    }

    for (let i = 0; i < tokens.length; i += 1) {
      const name = identifier(tokens[i]);
      if (!name || !rowNames.has(name)) continue;
      if (isPunct(tokens[i + 1], '.')) continue;
      if (fromItems.has(i) || aliasPositions.has(i)) continue;

      return {
        ok: false,
        reason: `Using "${name}" as a whole row is blocked by the access policy because it would include hidden columns. Select the columns you need by name.`,
      };
    }
  }

  return { ok: true };
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

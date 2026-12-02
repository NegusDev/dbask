import { readFileSync } from 'node:fs';
import { z } from 'zod';
import type {
  RelationshipInfo,
  TableInfo,
  TableSchema,
} from '../core/types/index.js';

/**
 * Which tables and columns the model may see and use.
 *
 * Rules are `table` or `table.column`; `*` matches any run of characters
 * (`audit_*`, `*.password*`). Matching ignores case and schema names.
 *
 * - `deny`: hidden. A rule without a column hides the whole table.
 * - `allow`: when present, only these are visible. `users` allows the whole
 *   table; `users.id` allows only that column of the table.
 * - Deny always wins over allow.
 *
 * This is defense in depth. The database account is the real boundary; see
 * docs/guide/access-policy.md.
 *
 * @experimental May change in any release.
 */
export interface AccessPolicyConfig {
  deny?: string[];
  allow?: string[];
}

interface Rule {
  source: string;
  table: RegExp;
  /** Undefined for a whole-table rule. */
  column?: RegExp;
}

const MAX_RULES = 1000;

function globToRegExp(pattern: string): RegExp {
  const escaped = pattern
    .split('*')
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
    .join('.*');
  return new RegExp(`^${escaped}$`, 'i');
}

function parseRule(raw: string): Rule {
  const source = raw.trim();
  const parts = source.split('.');

  if (!source || parts.length > 2 || parts.some((part) => part.trim() === '')) {
    throw new Error(
      `Invalid access policy rule "${raw}". Use "table" or "table.column"; "*" matches any characters.`,
    );
  }

  return {
    source,
    table: globToRegExp(parts[0]!.trim()),
    column: parts[1] === undefined ? undefined : globToRegExp(parts[1].trim()),
  };
}

function parseRules(list: unknown, label: 'deny' | 'allow'): Rule[] {
  if (list === undefined) return [];
  if (!Array.isArray(list) || list.some((item) => typeof item !== 'string')) {
    throw new Error(`Access policy "${label}" must be a list of strings.`);
  }
  if (list.length > MAX_RULES) {
    throw new Error(`Access policy "${label}" has more than ${MAX_RULES} rules.`);
  }
  return list.map(parseRule);
}

const fileSchema = z
  .object({
    deny: z.array(z.string()).optional(),
    allow: z.array(z.string()).optional(),
  })
  .strict();

/** Splits a comma-separated environment value into rules. */
export function splitRuleList(value: string | undefined): string[] | undefined {
  const items = (value ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
  return items.length > 0 ? items : undefined;
}

/** What one rule or the whole policy did to a database. Used by `dbask validate`. */
export interface PolicyReport {
  visibleTables: string[];
  hiddenTables: string[];
  /** `table.column` for each hidden column of a visible table. */
  hiddenColumns: string[];
  /** Rules that matched nothing. Usually a typo, which would silently leave data visible. */
  unmatchedRules: string[];
}

/**
 * A compiled access policy. Build one with `AccessPolicy.compile` or `loadAccessPolicy`.
 *
 * @experimental May change in any release.
 */
export class AccessPolicy {
  private constructor(
    private readonly deny: Rule[],
    /** One entry per source that has an allow list. Everything must be allowed by every layer. */
    private readonly allowLayers: Rule[][],
  ) {}

  /** A policy that hides nothing. */
  static readonly none = new AccessPolicy([], []);

  static compile(config: AccessPolicyConfig = {}): AccessPolicy {
    return AccessPolicy.fromSources(config);
  }

  /**
   * Builds one policy from several sources (a file, environment shortcuts).
   * Each extra source can only narrow access: deny lists are joined, and when
   * more than one source has an allow list, only what all of them allow stays
   * visible.
   */
  static fromSources(...configs: AccessPolicyConfig[]): AccessPolicy {
    const deny = configs.flatMap((config) => parseRules(config.deny, 'deny'));
    const layers = configs
      .filter((config) => config.allow !== undefined)
      .map((config) => parseRules(config.allow, 'allow'));

    // An empty allow list would hide everything, which is never what a user means.
    if (layers.some((layer) => layer.length === 0)) {
      throw new Error('Access policy "allow" is empty. Remove it, or list at least one table.');
    }

    return new AccessPolicy(deny, layers);
  }

  get isActive(): boolean {
    return this.deny.length > 0 || this.allowLayers.length > 0;
  }

  isTableHidden(table: string): boolean {
    const name = bareName(table);

    if (this.deny.some((rule) => rule.column === undefined && rule.table.test(name))) return true;
    return this.allowLayers.some((layer) => !layer.some((rule) => rule.table.test(name)));
  }

  isColumnHidden(table: string, column: string): boolean {
    if (this.isTableHidden(table)) return true;
    const name = bareName(table);

    if (this.deny.some((rule) => rule.column?.test(column) && rule.table.test(name))) return true;

    return this.allowLayers.some((layer) => {
      const rulesForTable = layer.filter((rule) => rule.table.test(name));
      // A whole-table allow shows every column; column allows show only those.
      if (rulesForTable.some((rule) => rule.column === undefined)) return false;
      return !rulesForTable.some((rule) => rule.column?.test(column));
    });
  }

  /** True when the table is visible but at least one of its columns is not. */
  hasHiddenColumns(table: string, columns: string[]): boolean {
    return !this.isTableHidden(table) && columns.some((column) => this.isColumnHidden(table, column));
  }

  filterTables(tables: TableInfo[]): TableInfo[] {
    return tables.filter((table) => !this.isTableHidden(table.name));
  }

  filterSchema(schema: TableSchema): TableSchema {
    return {
      ...schema,
      columns: schema.columns.filter((column) => !this.isColumnHidden(schema.table.name, column.name)),
    };
  }

  filterRelationships(relationships: RelationshipInfo[]): RelationshipInfo[] {
    return relationships.filter(
      (relationship) =>
        !this.isColumnHidden(relationship.table, relationship.column) &&
        !this.isColumnHidden(relationship.referencedTable, relationship.referencedColumn),
    );
  }

  private allRules(): Rule[] {
    return [...this.deny, ...this.allowLayers.flat()];
  }

  /** Every rule as written: deny first, then allow. */
  rules(): string[] {
    return this.allRules().map((rule) => rule.source);
  }

  /** Checks the rules against a real schema. Used by `dbask validate`. */
  report(schemas: TableSchema[]): PolicyReport {
    const visibleTables: string[] = [];
    const hiddenTables: string[] = [];
    const hiddenColumns: string[] = [];

    for (const schema of schemas) {
      const name = schema.table.name;
      if (this.isTableHidden(name)) {
        hiddenTables.push(name);
        continue;
      }
      visibleTables.push(name);
      for (const column of schema.columns) {
        if (this.isColumnHidden(name, column.name)) hiddenColumns.push(`${name}.${column.name}`);
      }
    }

    const matches = (rule: Rule): boolean =>
      schemas.some(
        (schema) =>
          rule.table.test(bareName(schema.table.name)) &&
          (rule.column === undefined || schema.columns.some((column) => rule.column!.test(column.name))),
      );

    return {
      visibleTables,
      hiddenTables,
      hiddenColumns,
      unmatchedRules: this.allRules().filter((rule) => !matches(rule)).map((rule) => rule.source),
    };
  }
}

/** Table names may arrive schema-qualified or quoted; rules never include a schema. */
export function bareName(name: string): string {
  const last = name.split('.').pop() ?? name;
  return last.replace(/^[`"[]|[`"\]]$/g, '');
}

/** Loads rules from a JSON file. Throws on any problem: a policy that cannot be read must not mean "no policy". */
export function loadPolicyFile(path: string): AccessPolicyConfig {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    throw new Error(
      `Cannot read DBASK_POLICY_FILE (${path}): ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (error) {
    throw new Error(`DBASK_POLICY_FILE (${path}) is not valid JSON: ${error instanceof Error ? error.message : String(error)}`);
  }

  const parsed = fileSchema.safeParse(json);
  if (!parsed.success) {
    throw new Error(
      `DBASK_POLICY_FILE (${path}) is invalid: ${parsed.error.issues.map((issue) => `${issue.path.join('.') || 'file'}: ${issue.message}`).join('; ')}. Only "deny" and "allow" (lists of strings) are supported.`,
    );
  }

  return parsed.data;
}

/**
 * Builds the access policy from the environment: `DBASK_POLICY_FILE`, plus the
 * `DBASK_DENY` and `DBASK_ALLOW` shortcuts. Each source can only narrow access.
 *
 * @experimental May change in any release.
 */
export function loadAccessPolicy(env: NodeJS.ProcessEnv = process.env): AccessPolicy {
  const sources: AccessPolicyConfig[] = [];

  const file = env.DBASK_POLICY_FILE?.trim();
  if (file) sources.push(loadPolicyFile(file));

  const deny = splitRuleList(env.DBASK_DENY);
  const allow = splitRuleList(env.DBASK_ALLOW);
  if (deny || allow) sources.push({ deny, allow });

  return AccessPolicy.fromSources(...sources);
}

const RESTRICTION =
  'This is a restriction set by whoever runs this database, not a missing object. Do not try to read it another way; tell the user that this data is restricted.';

/** What the model is told when it names a hidden table. */
export function hiddenTableMessage(table: string): string {
  return `Table "${table}" is hidden by the access policy and cannot be queried. ${RESTRICTION}`;
}

/** What the model is told when it names a hidden column. */
export function hiddenColumnMessage(column: string): string {
  return `Column "${column}" is hidden by the access policy and cannot be read, filtered or sorted on. ${RESTRICTION} Use only the columns that describe_table lists.`;
}

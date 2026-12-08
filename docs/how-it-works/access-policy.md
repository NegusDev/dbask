# Access policy

How tables and columns are hidden from the model. For how to configure it, see the [Access policy guide](/guide/access-policy).

## Purpose

Let someone point dbask at a production replica and keep chosen tables and columns away from the model, and therefore from the AI provider. It does not make dbask a security boundary on its own, and it does not mask values; it hides names completely.

## The flow

There are three layers, and they are meant to be used together.

1. **Hide from the model.** The tools filter what they return. `list_tables` leaves out hidden tables, `describe_table(s)` leaves out hidden columns, and `get_relationships` leaves out links that touch hidden names. The agent's own schema overview is filtered the same way. Because the model never sees a hidden name, it normally never writes it.
2. **Check every query.** If the model names a hidden table or column anyway, `execute_query` and `explain_query` refuse before the database sees the query, with an error that says the access policy hid it.
3. **The database enforces it.** The reliable boundary is a database account that cannot read those columns. `dbask grants` generates the `GRANT` statements from the same policy, so the two layers cannot drift apart. See the [guide](/guide/access-policy#make-the-database-enforce-it).

Layers 1 and 2 are ours. Layer 3 is the database's, and it is the only one that does not depend on dbask reading SQL correctly.

## How the query check works

There is no SQL parser here, only the tokenizer that the [validator](/how-it-works/safety-pipeline) already uses. The check works on names:

1. Refuse `SHOW` and `DESCRIBE`, and any use of system catalogs (`information_schema`, `pg_catalog`, `pg_*`), because they list every table and column.
2. Find which real tables the query names, by matching its names against the database's table list. A table cannot be read without being named.
3. If a named table is hidden, refuse.
4. For each named table, look up its columns, and note which are hidden. If any identifier in the query matches a hidden column of those tables, refuse. This includes uses that return nothing, like `WHERE email LIKE 'a%'`, because filtering on a hidden value reveals it one letter at a time.
5. If a named table has hidden columns, also refuse the forms that include them without naming them: `SELECT *` and `t.*`, and `NATURAL JOIN`. `COUNT(*)` is fine.
6. On PostgreSQL, also refuse a table or alias name used as a whole row (`SELECT users FROM users`), which returns every column.

## How `dbask grants` works

It reuses the policy object, so the rules are the same ones that hide names from the model.

1. Load the policy (a policy that cannot be read stops it) and the `DB_*` settings. No AI key is needed.
2. List the tables and describe each one through the normal database adapter. This only reads schema.
3. For each table, ask the policy which columns are visible. A hidden table is skipped; a table whose every column is hidden is skipped; a table with all columns visible gets one table-level `GRANT SELECT`; otherwise it gets a column-level `GRANT SELECT (...)`.
4. Print the SQL to stdout and a one-line summary to stderr. The account name and host are validated before they are written into the SQL, and identifiers are quoted. Nothing is executed.

Because grants are only ever additive and list names explicitly, anything the script does not mention stays unreadable, including tables created later.

## Rules that always hold

- **Fail closed.** If dbask cannot read the schema to check a query, it refuses. If the policy file cannot be read, dbask does not start. If a query cannot be tokenized, it is refused.
- **Sources only narrow.** The file, `DBASK_DENY` and `DBASK_ALLOW` combine so that no source can reopen what another hid.
- **Deny wins.** A deny rule overrides any allow rule.
- **Over-refusing is acceptable; leaking is not.** A safe query that shares a column name with a hidden column is refused. The model is told what to change.

## When something fails

- A refused query returns a tool error naming the access policy, and tells the model to report the data as restricted instead of looking for another way.
- A refused query is not sent to the database, and does not use up one of the model's SQL attempts.
- A typo in a rule (`users.emial`) would silently leave data visible. `dbask validate` warns about rules that match nothing.

## Known limits

- It works on names it can see in the query text. It cannot see inside **views** or **stored functions**, so a view built on a hidden column exposes it unless the view is hidden too.
- Free-text columns that stay visible can contain sensitive values.
- No masking. Showing `***` for a column would not stop the model filtering on the real value, so it needs a parser to apply inside the query; that is planned for a later release.
- The check is only as complete as the table list it matches against; a table the account cannot see is not a concern, because the account cannot read it either.

## Where the code and tests are

- Rules, loading and filtering: `src/safety/access-policy.ts`. Tests: `tests/access-policy.test.ts`.
- The query check: `src/safety/access-enforcement.ts`. Tests: `tests/access-enforcement.test.ts` (each case runs on both dialects).
- Where it plugs into the tools and the agent: `src/core/tools/`, `src/core/agent/agent.ts`. Tests: `tests/access-tools.test.ts`.

# Safety pipeline

## Purpose

Make sure a question can only read data, only the data it is allowed to read, and only within limits. It does not decide whether the SQL is correct or whether the answer is right; that is the model's job and the [evals](/guide/evals) measure it.

## The flow

When the model calls `execute_query` (or `explain_query`), the call passes through these steps in order. The first step that refuses stops the query, and the database never sees it.

1. **SQL validator.** The query is split into tokens, so text inside strings, quoted names and comments is never mistaken for SQL. Then it must be exactly one statement, start with an allowed keyword (`SELECT`, `WITH`, `EXPLAIN`, `SHOW`, and `DESCRIBE` on MySQL), contain no blocked keyword (`INSERT`, `DROP`, `GRANT`, `INTO`, ...), no blocked function (`SLEEP`, `LOAD_FILE`, `pg_sleep`, file readers, advisory locks, ...), and no locking read (`FOR UPDATE`).
2. **Access policy** (only when one is configured). Refuses queries that name hidden tables or columns. See [Access policy](/how-it-works/access-policy).
3. **Read-only session on the server.** The adapter runs the statement in a read-only transaction, so the database itself refuses writes even if steps 1 and 2 missed something. See [Database adapters](/how-it-works/database-adapters).
4. **Limits.** A row limit, a result size limit and a timeout. A timed-out query is cancelled on the server.
5. **Rollback.** The transaction is always rolled back, whatever happened.

Around the tools, the agent adds its own bounds: at most three SQL attempts per question, the same SQL is never run twice, and a step budget. See [Agent loop](/how-it-works/agent-loop).

## Audit log

When `DBASK_AUDIT_LOG` is set, every tool call is recorded around this pipeline, in one place: the tool registry wraps each tool, so the CLI, the SDK agent and the MCP server all record the same way.

1. A `tool_start` line is written and flushed to disk **before** the call. If that fails, the call does not run.
2. The tool runs through the steps above.
3. A `tool_end` line is written with the outcome, a reason (`validation`, `access_policy`, `connection`, ...) and the row count. If that fails, the result is withheld.

The order is what makes "no record, no query" true, instead of "we try to record". Result rows are never written. See [Audit log](/advanced/audit-log).

## Rules that always hold

- **Every path uses the same tools.** The CLI, the SDK and the MCP server call the same functions, so none of them can skip a step.
- **Refusals are results, not crashes.** A refused query comes back to the model as an error message saying why, so it can correct itself or tell the user. It is flagged as not executed, which means it does not use up one of the model's attempts.
- **Fail closed.** When a check cannot tell whether something is safe, it refuses. A false refusal costs one retry; a missed one could cost data.
- **With an audit log on, no record means no query.** A call is not run until its start line is on disk, and a result is not returned until its end line is.
- **The database has the last word.** Steps 1 and 2 are checks on text. Step 3 is enforced by the database, and is the one that does not depend on dbask understanding the SQL correctly.

## When something fails

- **Validator or policy refuses:** the model gets the reason as a tool error. Nothing reaches the database.
- **Timeout:** the query is cancelled on the server and the model gets "Query timed out after N ms and was cancelled."
- **Result too large:** rows are cut at the limits and the result is flagged `truncated`, so the model is told it is incomplete.
- **Database error:** returned to the model as an error message.

## Known limits

- The validator and the policy check read SQL text without a full SQL parser. That is why they are conservative.
- Nothing here limits *which rows* a user may see. There is no per-user or per-tenant access control; the database account is the boundary.

## Where the code and tests are

- Validator: `src/safety/sql-validator.ts` and `src/safety/sql-tokenizer.ts`. Tests: `tests/sql-validator.test.ts`, `tests/sql-validator-postgres.test.ts`.
- Policy check: `src/safety/access-enforcement.ts`. Tests: `tests/access-enforcement.test.ts`.
- The order of the steps: `src/core/tools/execute-query.ts`. Tests: `tests/tools-registry.test.ts`, `tests/access-tools.test.ts`.
- Limits and read-only sessions: `src/database/`. Tests: `tests/mysql-adapter.test.ts`, `tests/postgres-adapter.test.ts`, `tests/result-limits.test.ts`.

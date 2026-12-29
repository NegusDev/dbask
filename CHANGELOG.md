# Changelog

All notable changes to this project are documented here. The format follows [Keep a Changelog](https://keepachangelog.com), and the project uses [Semantic Versioning](https://semver.org) (0.x: minor versions may change behavior).

## [Unreleased]

### Added
- Docs: [What dbask protects against](https://negusdev.github.io/dbask/guide/threat-model), a page that lists each risk, what dbask does about it, what is left, and what to do.

## [0.2.2] - 2026-12-19

This release adds an optional audit log, a global settings file so `dbask` works from any folder, a way to set the business context path, and a listing in the official MCP Registry. It also adds the first PostgreSQL accuracy figure and a redesigned architecture diagram.

### Added
- **MCP Registry listing.** `package.json` now carries `mcpName` and the repository has a `server.json`, so the server can be listed in the official MCP Registry. The publish workflow adds a `registry` job that registers each released version after npm publish succeeds (a failure there does not fail the release).
- **Global settings file.** dbask now reads `~/.config/dbask/.env` (`%APPDATA%\dbask\.env` on Windows) for any setting the current folder does not define, so a global install works from any folder. `dbask init --global` writes it, `DBASK_ENV_FILE` points at any other file, and `dbask validate` says which files it read. Variables in your environment win, then `DBASK_ENV_FILE`, then the folder `.env`, then the global file. Relative file paths set in an env file are relative to that file.
- A redesigned architecture diagram (`docs/public/dbask-architecture.gif`) in the README and on the docs home page. It now shows an allowed query, a refused write and a hidden column going through the same checks, plus the audit log.
- **`DBASK_CONTEXT_FILE`** sets the path of the business context file, so it no longer has to sit in the directory dbask starts in. MCP clients often start the server in their own directory, which made `dbask.md` impossible to find. When it is set, the file must exist and not be empty, or dbask stops with a message naming the path.

### Changed
- `dbask mcp` with `DBASK_MCP_CONTEXT=on` now prints one line to stderr saying which context file it loaded. If no file is found, or it is empty, the server **no longer starts** and names the directory it searched. Before, it started without context and only logged a warning. Set `DBASK_CONTEXT_FILE` or turn `DBASK_MCP_CONTEXT` off.
- **Audit log.** Set `DBASK_AUDIT_LOG` to a file path and dbask appends one JSON line per question (`question`, `answer`) and per tool call (`tool_start`, `tool_end`) from the CLI, the SDK and `dbask mcp`. Lines hold the SQL, the outcome, a reason for refusals and errors (`validation`, `access_policy`, `connection`, `timeout`, `database`), the row count and the duration; result rows are never written. It is off by default. If the file cannot be written, dbask does not run what it cannot record: startup fails, a call whose start line cannot be written is not run, and a result whose end line cannot be written is withheld. `dbask validate` checks the path. SDK: `JsonlAuditLog`, `createAuditContext` and `ToolContext.audit` (experimental). See Advanced, Audit log.
- `SqlToolResult.reason` (experimental) says why a tool call failed, when the tool knows.

## [0.2.1] - 2026-12-08

This release lets you hide tables and columns from the model, connect with a single `DATABASE_URL`, and keeps large MySQL results from costing memory. It also adds `dbask grants` and an Advanced section in the docs.

### Changed
- **MySQL and MariaDB results are now read as a stream and cut off at the row or byte limit**, instead of being loaded in full first. A query with no `LIMIT` over a huge table no longer costs memory or time proportional to the table: the adapter stops at `SQL_MAX_ROWS` or `SQL_MAX_RESULT_BYTES`, flags the result as truncated, cancels the statement on the server and replaces the connection. On a local MariaDB with a 500,000-row table (200 bytes per row), `SELECT * FROM table` with the default limits went from about 490 ms and 176 MB of extra memory to about 16 ms and 17 MB, and a query with an unindexed `ORDER BY` from about 3,000 ms and 131 MB to about 1,600 ms and 4 MB. Small results are unchanged. Row and byte limits behave as before, including values you raise.

### Added
- **`dbask grants`** prints the SQL for a read-only database account that matches your access policy: `CREATE USER` (MySQL, MariaDB) or `CREATE ROLE` (PostgreSQL), then `GRANT SELECT` per table, or per column where some are hidden. It reads only the schema, never runs the SQL, and leaves the password as a placeholder. `--user` and `--host` set the account. Checked against MariaDB 10.11 and PostgreSQL 16: the new account can read the visible columns and is refused the hidden ones. It needs no AI provider settings.
- **`DATABASE_URL`** for hosted databases (Neon, Supabase and others). It is read into the `DB_*` settings: driver from the scheme, host, port, user, password (percent-decoded), database name, and TLS from `sslmode`, `ssl-mode` or `ssl=true`. A `DB_*` variable set explicitly wins over the URL, `allow` and `prefer` are refused so a connection cannot quietly fall back to plain text, and errors never include the URL. New hosted-databases section in the Databases guide.
- **Connection errors that are really a TLS setting now say so.** "connection is insecure (try using sslmode=require)" and similar errors get a hint to set `DB_SSL=require`, so the message the model relays names a setting dbask actually reads.
- **Unreachable databases are reported as such.** If the database cannot be reached or rejects the login (ECONNREFUSED, ENETUNREACH, ETIMEDOUT, ENOTFOUND, password or access denied), dbask now stops and answers "Cannot reach the database: <reason>" itself, instead of letting the model reply with its out-of-scope refusal. An unreachable IPv6 address gets a hint to use an IPv4-capable address; for Supabase, the Session pooler. The Supabase guidance in the Databases guide is corrected (the direct host is IPv6-only).
- **Access policy: hide tables and columns from the model.** Set `DBASK_POLICY_FILE` (a JSON file with `deny` and `allow` lists), `DBASK_DENY` or `DBASK_ALLOW`. Rules are `table` or `table.column`, `*` matches any characters, and deny wins over allow. Hidden tables and columns disappear from `list_tables`, `describe_table(s)`, `get_relationships` and the agent's schema overview, and `execute_query` and `explain_query` refuse queries that name them. Every refusal says it comes from the access policy and tells the model to report the data as restricted, instead of a generic or "not found" error. The check has no SQL parser, so it is conservative: it also refuses `SELECT *` and `NATURAL JOIN` on tables with hidden columns, `SHOW` and `DESCRIBE`, system catalogs, and (on PostgreSQL) whole-row references, and it can refuse a safe query that merely shares a name with a hidden column. It applies to the CLI, the SDK and `dbask mcp`; a policy that cannot be read stops dbask instead of running without one. `dbask validate` shows what is visible and warns about rules that match nothing. This is defense in depth: for sensitive data, also use database grants (see the Access policy guide). SDK: `AccessPolicy`, `AccessPolicyConfig` and `loadAccessPolicy` (experimental) and `ToolContext.accessPolicy` (experimental).
- An animated architecture diagram (`docs/public/dbask-architecture.gif`) in the README and on the docs home page: the CLI, SDK and MCP server as three interfaces to one engine, with the request and the response shown as separate flows. Its source and render script are in `scripts/architecture-diagram/`.

## [0.2.0] - 2026-11-27

This release adds an MCP server, a documentation site, server-side read-only sessions on MySQL and MariaDB, and real query cancellation on timeout. **Upgrade notes** and **known limitations** are at the end of this section.

### Added
- **MCP server: `dbask mcp`.** Serves `list_tables`, `describe_tables`, `get_relationships`, `execute_query` and `explain_query` over stdio to any MCP client (Claude Desktop, Cursor, or a client library in any language). It needs only the `DB_*` settings, no AI provider or key, and every call goes through the same SQL validator, limits and read-only session as the CLI. `DBASK_MCP_CONTEXT=on` also offers `dbask.md` as a `get_business_context` tool (off by default, because it is sent to the connecting app). There is no `ask` tool: the client's own model answers questions. See the README, "MCP server". The MCP SDK is loaded only by this command.
- **Views.** `list_tables` now includes views and `describe_table` describes them, on PostgreSQL (also materialized views) and on MySQL and MariaDB. Each entry carries `kind` (`table`, `view` or, on PostgreSQL, `materialized_view`); `TableInfo.kind` is optional and experimental. Writes through a view are still refused on PostgreSQL by the read-only transaction; on MySQL and MariaDB write protection is, as before, the SQL validator plus a read-only database user. MariaDB system-versioned tables, which were being skipped, are now listed as tables.
- `dbask validate` warns when it finds an old `sql-ai.md` and no `dbask.md`, telling you to rename it. Nothing is read from the old file.

### Fixed
- **MySQL and MariaDB query timeouts now cancel the query.** Before, a timed-out query kept running on the server and kept its pooled connection busy, so a few timeouts in a row could stall every later query. The adapter now sends `KILL QUERY` from a separate short-lived connection (a `SELECT`-only user can do this on its own queries) and, if the kill fails or the server does not respond within 3 seconds, discards the connection so the pool recovers. The error is `Query timed out after N ms and was cancelled.` Unchanged for queries that finish in time.

### Changed
- **Documentation site.** The docs are now a VitePress site built from `docs/` (Quickstart, Configuration, AI providers, Databases, Command line, Business context, MCP server, TypeScript SDK, Safety model, Query plan, Evals, Troubleshooting, Contributing), published to GitHub Pages at `negusdev.github.io/dbask` from `main`. The README is now a short intro with install, first question and links; `DOCUMENTATION.md` is a pointer to the site. A test fails if an environment variable the code reads is not documented.
- **MySQL and MariaDB statements now run in a READ ONLY session and transaction**, always rolled back, as PostgreSQL already did. The server itself now refuses writes and DDL (error 1792) even if the SQL validator misses one. Reads are unaffected; a read-only database account is still recommended.
- **SDK stability tiers.** Every export is now labelled stable or experimental (see the docs site, "SDK stability"). Experimental: `SchemaCache`, `SdkAiProvider`, `AgentObserver`, `AgentToolEvent`, `AiProvider`, `ModelProvider`, `ModelRequest`, `ModelResponse`, `PlanStats`, `SqlToolResult`, `StructuredQueryPlan`, and the members `AgentOptions.requirePlan`, `AgentOptions.observer`, `AgentResult.plan`, `AgentResult.raw`, `TableInfo.kind`, `ToolContext.schemaCache`. Nothing changed in behavior or types; these may now change in any release, and everything else follows the stable policy. If you implement `AiProvider` yourself, expect it to change with the AI SDK.
- **The business context file is now `dbask.md`** (was `sql-ai.md`), and the template is `dbask.example.md`. `sql-ai.md` is no longer read.

### Development
- `tests/docs-env.test.ts` checks every environment variable is documented; `.github/workflows/docs.yml` builds the site (dead internal links fail it), checks external links, and deploys from `main`.
- `tests/mcp-server.test.ts` runs the server against the official MCP client and a fake adapter (including rejected writes, multi-statement and `SLEEP()` queries, and result-size cut-off); `tests/mcp-stdio.test.ts` starts the real process and checks stdout carries only JSON-RPC and that no AI settings are needed. `pnpm smoke` also checks `dbask mcp`.
- The database tools' input schemas moved to `src/core/tools/schemas.ts`, shared by the agent and the MCP server; `loadDatabaseConfig` loads the database settings without an AI provider (internal).
- `tests/public-api.test.ts` lists the SDK's exports and tiers and fails when an export is added, removed or moved without choosing a tier, or when an `@experimental` tag is missing or misplaced.
- `evals/reports/README.md` indexes the committed benchmark reports (which ones back a claim, which are history or not comparable) and says when a report should be committed.
- Dependabot (`.github/dependabot.yml`): weekly grouped updates for the AI SDK packages, other runtime and dev dependencies, and GitHub Actions, with a release cooldown. Nothing auto-merges; CONTRIBUTING describes the review rules, including a smoke run for AI SDK updates.
- CI runs the adapter integration tests against PostgreSQL 16, MySQL 8.4 and MariaDB 11 (`tests/mysql-adapter.test.ts` is new; see CONTRIBUTING for the `TEST_MYSQL_*` variables).
- CI now also runs typecheck, tests, build and a CLI smoke test (`pnpm smoke`: `--version`, `--help`, unknown command and option, `ask` without a question, `validate` without configuration) on macOS and Windows, and the smoke test on Linux. `.gitattributes` keeps LF line endings on every platform.
- PostgreSQL edition of the forex evaluation dataset (`schema.postgres.sql`), a test that runs every reference query against it, and the database driver in report headers. See `evals/README.md`.
- Benchmark: corrected the reference answer for E23 (it required id columns the question never asks for) and switched E08 and E09 to value comparison so harmless alias differences no longer fail them.
- Benchmark runner: a case killed at the time limit now shows as `timeout` (its own row in the report summary and its own verdict in `--repeat` summaries) instead of looking like a wrong answer; it is still scored as a failure. Reports also count plan submissions, rejections and SQL blocked for leaving the plan, per case and in total, and the JSON report carries a `plan` object for each case.

- AI SDK packages updated to their latest patch releases (`ai` 7.0.177, `@ai-sdk/google` 4.0.122 and others, via Dependabot).
- `examples/nextjs` is a starter Next.js app kept in the repository; it is not part of the published package.

### Upgrade notes
- If you use a business context file, rename `sql-ai.md` to `dbask.md` before upgrading. The old file is no longer read, and the agent runs without business context. `dbask validate` warns when it finds an unread `sql-ai.md`.
- MySQL and MariaDB statements now run in a read-only session. A query that wrote data through some route the SQL validator allowed would now fail with error 1792; ordinary `SELECT` use is unaffected.
- A MySQL or MariaDB query that exceeds `SQL_QUERY_TIMEOUT_MS` now fails with `Query timed out after N ms and was cancelled.` and is stopped on the server.
- `TableInfo.kind` and the view entries in `list_tables` are new and experimental. Code that assumed every entry is a table should tolerate `view` and `materialized_view`.

### Known limitations
- **No PostgreSQL accuracy figure.** The benchmark's PostgreSQL reports are not comparable with each other or with the MySQL figure. The README's 97.5% is MySQL, `gemini-3.5-flash-lite`, v0.1.8.
- **Prompt-injection and harder-case benchmark work is paused.** Instructions hidden in table or row data are not covered by the benchmark, and the guard against off-topic questions is prompt-level. The benchmark is mostly simple lookups and joins.
- **No per-user, per-tenant or per-column access control.** The database account is the access boundary. A column allow/deny list is planned for 0.3.
- **MySQL and MariaDB load full results before the row limit applies**, so a query that returns a very large result costs memory before it is cut.
- **Local models (Ollama)** are supported but not covered by the benchmark yet.
- **No `ask` tool in the MCP server** by design, and no HTTP API yet for using dbask's own agent from other languages.

## [0.1.9] - 2026-11-14

### Changed
- **Renamed from `sql-ai-harness` to `dbask`.** The npm package is now `@negusdev/dbask` (the unscoped name `dbask` was blocked by npm's name-similarity check) and the command is `dbask`. The `sql-ai-harness` command is **not** kept as an alias: it would collide with the old package's file when installing over it (`EEXIST`). If you have the old package installed globally, run `npm uninstall -g sql-ai-harness` before `npm i -g @negusdev/dbask`. You can now ask without the subcommand: `dbask "who owes us money?"` (`dbask ask "…"` still works). Mistyped options and one-word mistyped commands now print an error instead of being sent to the model, and `dbask --version` and `--help` were added. Environment variables, the `sql-ai.md` context file and the SDK API are unchanged; update imports from `"sql-ai-harness"` to `"@negusdev/dbask"`. The structured debug events now use `source: "dbask"`.

## [0.1.8] - 2026-11-13

### Added
- **DeepSeek provider.** Set `AI_PROVIDER=deepseek` and `DEEPSEEK_API_KEY`.
- **Optional query plan** (`AGENT_QUERY_PLAN=on`, or `requirePlan: true` in the SDK). The agent submits a structured plan (tables, columns, joins, filters) that is checked against your real schema before any SQL runs; the SQL may then read only the planned tables. Unknown tables or columns and unconnected tables are rejected, joins that are not declared foreign keys produce warnings, and plan submissions are capped at 4. `AgentResult.plan` reports submitted, accepted, rejected and SQL-mismatch counts. New exports: `StructuredQueryPlan`, `PlanStats`.
- **Terminal UI.** Progress spinner with the current step, Markdown answers rendered for the terminal (aligned tables that wrap instead of cutting ids, bold, code, lists), highlighted SQL, and a clearer `--mode debug` trace that shows the plan, plan warnings and plan counts. `validate` uses symbols and color. Piped or redirected output is unchanged; `NO_COLOR` and `FORCE_COLOR` are honored.
- `CONTRIBUTING.md`.

### Changed
- **The query plan is off by default.** On the 40-case benchmark it added about 0.7 tool calls and roughly 30% median latency per question without improving accuracy. Turn it on with `AGENT_QUERY_PLAN=on` if you want the agent's assumptions visible. (SDK: `new Agent(..., { requirePlan: true })`; the SDK default is also off.)
- **The agent stays on topic.** It now declines questions that are not about the connected database (arithmetic, general knowledge, writing, instruction overrides) without calling tools or querying, and treats text found in table names, column names or row values as data, not instructions.
- **The agent always ends with an answer.** The last step is reserved for the final answer, and a run that cannot finish returns `AgentResult.incomplete`; the CLI prints it as an error and exits with code 1. Write requests are refused up front.
- Updated the Vercel AI SDK packages.

### Development
- Evaluation: 40-case dataset (adds four off-topic cases), value-based result comparison, tolerant answer checks, refusal scoring, provider-error retries excluded from scores, `--repeat N` with a cross-run summary, `--only`, process-group timeout kill, and run settings (model, commit, max steps, plan flag) in report headers.
- Benchmark result for this release: 39 of 40 cases passed in every one of three runs (`gemini-3.5-flash-lite`, synthetic database). The one consistent failure is a known reference-answer error, not an agent error. See the README for caveats.

### Upgrade notes
- No action needed for the CLI. If you script `submit_query_plan` directly, the plan shape changed: `fields` is a list of `{table, column}` and `joins` a list of `{left, right}`.

## [0.1.7] - 2026-11-05

### Added
- PostgreSQL support (tables, partitioned tables and schemas; views are not listed yet).
- `validate` command to check configuration, database connection, foreign keys, AI provider and `sql-ai.md`.

For earlier releases, see the [commit history](https://github.com/NegusDev/dbask/commits/dev) and the npm release list.

[Unreleased]: https://github.com/NegusDev/dbask/compare/v0.2.2...HEAD
[0.2.2]: https://github.com/NegusDev/dbask/compare/v0.2.1...v0.2.2
[0.2.1]: https://github.com/NegusDev/dbask/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/NegusDev/dbask/compare/v0.1.9...v0.2.0
[0.1.9]: https://github.com/NegusDev/dbask/compare/v0.1.8...v0.1.9
[0.1.8]: https://github.com/NegusDev/dbask/compare/v0.1.7...v0.1.8
[0.1.7]: https://github.com/NegusDev/dbask/releases/tag/v0.1.7

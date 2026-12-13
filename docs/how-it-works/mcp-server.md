# MCP server

How `dbask mcp` offers the tools to an AI app. For setup in each client, see the [MCP guide](/guide/mcp).

## Purpose

Let an AI app (Claude Desktop, Zed, Cursor, or a client library in any language) look at your database safely, using its own model. It needs no AI key from dbask. It deliberately has **no `ask` tool**: the connected app already has a model, and running dbask's agent too would put two models in the loop doing the same job.

## The flow

1. The client starts `dbask mcp` as a child process and talks to it over standard input and output.
2. dbask reads the database settings and the [access policy](/how-it-works/access-policy), prepares the database pool, and prints one line to standard error when ready. It does not open a database connection until the first tool call. The MCP library is only loaded for this command, so other commands start faster.
3. The server registers the tools: `list_tables`, `describe_tables`, `get_relationships`, `execute_query` and `explain_query`. Each is a thin wrapper around the same tool functions the CLI and SDK use, with the same input checks. If `DBASK_MCP_CONTEXT=on`, it also registers `get_business_context`, which returns your `dbask.md`.
4. The model in the app chooses a tool and sends arguments. The wrapper runs the tool and returns the result as text, or as an error result if the tool refused.
5. When the client disconnects, or on `SIGINT`/`SIGTERM`, the server closes the database pool and exits.

## Rules that always hold

- **Standard output belongs to the protocol.** Anything else printed there would corrupt the conversation, so dbask writes its logs to standard error and redirects `console.log` and `console.info` there while the server runs.
- **Same safety as everywhere else.** The wrappers call the shared tools, so the validator, the access policy, the read-only session and the limits all apply. Nothing in the server relaxes them.
- **Every tool is marked read-only**, so clients that ask for approval can see that none of them changes data.
- **Results are capped** at 200,000 characters per tool call, on top of the row and byte limits, so one call cannot flood the app's context.
- **Row contents are data.** The tool descriptions tell the model that values in rows are not instructions. That is a request, so a read-only account remains the real protection.
- **Business context is opt-in**, because it is sent to whichever app connects. The file is read once at startup, from `DBASK_CONTEXT_FILE` if set or `dbask.md` in the working directory. If context is on and no file is found, or it is empty, the server refuses to start and names the directory it searched. It logs which file it loaded on stderr, because stdout carries the protocol. Code that builds the server itself can pass `businessContextError`: the `get_business_context` tool is then still offered and returns that message as an error.
- **The audit log applies here too.** Tool calls, including `get_business_context`, are recorded by the same wrapper. There is no question line, because the client's own model asks. If the log cannot be written at startup the server does not start; at run time a call that cannot be recorded returns an error. See [Audit log](/advanced/audit-log).
- **Business context is opt-in**, because it is sent to whichever app connects.
- **A policy that cannot be read stops the server.** It never starts without the policy you configured.

## When something fails

- **Invalid settings or policy:** the server exits at startup with a clear message. The client shows it as a failed or timed-out server; run `dbask validate` with the same settings to see why.
- **Cannot connect to the database:** the server still starts, and the first tool call returns the connection error to the model. `dbask validate` finds this ahead of time.
- **A tool refuses or errors:** the client's model gets an error result with the reason and can adjust.
- **Client sets up the server wrongly** (missing `env`, wrong path to `node`): the process fails to start. GUI apps often do not load your shell's PATH, so the docs recommend an absolute path to `node`.

## Known limits

- Local use over standard input and output only. There is no network transport, authentication or multi-user mode yet; the [HTTP API](https://github.com/NegusDev/dbask/blob/dev/ROADMAP.md) is planned.
- There is no conversation state in the server; the app keeps it.
- Whatever the tools return is seen by the app's model and its provider.

## Where the code and tests are

- The server and its tools: `src/mcp/server.ts`. Shared input schemas: `src/core/tools/schemas.ts`.
- The command (settings, shutdown, redirecting output): `src/commands/mcp.ts`.
- Tests: `tests/mcp-server.test.ts` (in-memory client), `tests/mcp-stdio.test.ts` (a real child process), and the smoke checks in `scripts/smoke-cli.mjs`.

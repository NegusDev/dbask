# Audit log

::: tip Optional
Off by default. Turn it on when you need a record of what was asked and what ran, for example when other people use dbask against data that matters.
:::

The audit log is a file with one JSON line for each question and each tool call. It answers "what did the model ask the database, and what was refused?" after the fact.

## Turn it on

```bash
DBASK_AUDIT_LOG=/var/log/dbask/audit.jsonl
```

Use an absolute path for `dbask mcp`: MCP clients often start the server in their own directory. The file is created with mode `0600` and lines are only ever appended. dbask does not rotate it; use `logrotate` or your platform's equivalent. `dbask validate` checks that the file can be written.

Over MCP, set it in the server's `env` block with the other settings.

## What a line looks like

```json
{"v":1,"ts":"2026-12-12T15:20:01.412Z","session":"s_4f1a09bc2d","interface":"cli","question_id":"q_8f2c11a0e3","type":"tool_end","call":"c_91ab33f0e2","tool":"execute_query","outcome":"rejected","reason":"access_policy","error":"Column users.email is hidden by the access policy.","duration_ms":3}
```

Every line has `v` (format version), `ts`, `session` (one per dbask process), and `interface` (`cli`, `sdk` or `mcp`). The rest depends on `type`:

| `type` | When | Fields |
|---|---|---|
| `question` | A question is asked (CLI and SDK) | `question_id`, `question` |
| `tool_start` | Before a tool runs | `call`, `tool`, `input` (the SQL, or the table names) |
| `tool_end` | After it finishes | `call`, `tool`, `outcome`, `reason`, `error`, `row_count`, `truncated`, `duration_ms` |
| `answer` | The question is finished | `question_id`, `steps`, `tool_calls`, `incomplete`, `duration_ms` |

`outcome` is `ok`, `rejected` (refused before reaching the database) or `error` (reached the database, or the database could not be reached). `reason` says why: `validation`, `access_policy`, `invalid_input`, `connection`, `timeout` or `database`. Match a `tool_start` to its `tool_end` with `call`, and group everything one question did with `question_id`. Over MCP there is no question, because the connected app's own model asks; those lines carry only the session.

## What it does not contain

Result rows are never logged, only the row count. But the SQL and the question are written as given, so a query such as `WHERE email = 'ann@example.com'` puts that address in the file. Treat the file as sensitive, and keep it where only the people who should see questions and SQL can read it.

A refused query is logged with the names it used, including hidden table and column names. That is the point: it shows what was attempted.

## If the file cannot be written

dbask does not run anything it cannot record.

- At startup, an unwritable path stops dbask with a message naming the path.
- A call whose `tool_start` line cannot be written is not run. The tool returns an error that says the audit log failed.
- A call that ran but whose `tool_end` line cannot be written has its result withheld.
- In the CLI and SDK, a question that cannot be recorded throws an `AuditLogError` instead of returning an answer.

A full disk is the usual cause. Free space and the next call works again. A line that was half-written when the disk filled may be left in the file; skip lines that do not parse.

## Look through it

With [`jq`](https://jqlang.github.io/jq/):

```bash
# Everything that was refused, and why
jq -c 'select(.type=="tool_end" and .outcome=="rejected") | {ts, tool, reason, error}' audit.jsonl

# The SQL that ran, with its row count
jq -c 'select(.type=="tool_end" and .tool=="execute_query" and .outcome=="ok") | {call, row_count}' audit.jsonl

# Slowest queries
jq -s 'map(select(.type=="tool_end" and .tool=="execute_query")) | sort_by(-.duration_ms) | .[:10][] | {ts, call, duration_ms}' audit.jsonl

# One question, start to finish
jq -c 'select(.question_id=="q_8f2c11a0e3")' audit.jsonl
```

The SQL is on the `tool_start` line and the result on the `tool_end` line with the same `call`.

## In the SDK

Put an audit context on the tool context. `JsonlAuditLog` writes the file; any object with `record(event)` and an optional `close()` also works, for example to send events to your own logging. A sink's `record` must reject when it cannot store the event, because that is what makes dbask stop.

```ts
import { Agent, JsonlAuditLog, createAuditContext } from "@negusdev/dbask";

const log = await JsonlAuditLog.open("/var/log/dbask/audit.jsonl");

const agent = new Agent(provider, {
  database,
  safety: config.safety,
  audit: createAuditContext(log, "sdk"),
});

// ...
await log.close();
```

These APIs are experimental and may change in any release. See [How it works](/how-it-works/safety-pipeline#audit-log).

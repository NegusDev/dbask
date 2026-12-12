# Agent loop

How a question becomes an answer in the CLI and the SDK. The MCP server does not use this; see [MCP server](/how-it-works/mcp-server).

## Purpose

Turn one plain-language question into a short, honest answer by letting an AI model use the tools in a bounded loop. It does not remember earlier questions: each `ask()` starts fresh. It does not guarantee the model is right; it limits how much damage and waste a wrong turn can cause.

## The flow

1. **Discover relationships once.** Before the model is called, the agent reads the foreign keys (with any [access policy](/how-it-works/access-policy) applied) and puts them in the prompt, so the model joins tables along real links instead of guessing.
2. **Build the instructions.** The system prompt tells the model who it is, to use the schema tools before writing SQL, to treat text in names and rows as data, to stay read-only, to decline questions that the database cannot answer, and to say plainly when a result is empty or incomplete. It adds dialect-specific notes and your optional [business context](/guide/context).
3. **Run the loop.** The model alternates between calling tools and reading the results, up to the step budget (`AGENT_MAX_STEPS`, default 8). The last step cannot call tools and is reserved for the written answer.
4. **Apply the bounds on `execute_query`.** At most three SQL attempts per question. The same SQL is never run twice. A query the validator or the policy refused is not counted as an attempt, so the model can correct it.
5. **Record it, when an audit log is on.** `ask()` writes a `question` line first, runs the loop on a copy of the agent whose tool context carries that question's id, and writes an `answer` line at the end. If either line, or a tool call's lines, cannot be written, `ask()` throws an `AuditLogError` instead of returning an answer. See [Audit log](/advanced/audit-log).
6. **Return the answer.** The result carries the text, the number of steps and tool calls, and the raw provider payload. The response mode (`natural`, `technical` or `debug`) only changes how the model is told to word the answer: plain language, with the SQL, or with extra technical detail. If the model produced no text, the result says so and is flagged `incomplete`.

An optional [query plan](/guide/query-plan) step makes the model submit a plan that is checked against the real schema before any SQL runs. It is off by default, because on the benchmark it added latency without improving accuracy.

## Rules that always hold

- **The agent only uses the registered tools.** It cannot reach the database any other way, so every safety step applies.
- **Bounded work.** Steps, SQL attempts and plan submissions all have hard limits, so a confused model cannot loop forever or hammer the database.
- **Failures are information.** A refusal or an error goes back to the model as a tool result. The model decides whether to correct the query or to explain the limit to you.
- **The schema the model sees is already filtered.** Hidden tables and columns are removed before the prompt is built, not after.

## When something fails

- **Step budget used up:** you get a message saying the model finished without an answer, with a hint to narrow the question or raise `AGENT_MAX_STEPS`.
- **Attempts used up:** the tool tells the model to answer from what it has and state the limit.
- **Provider error (bad key, rate limit):** raised to the caller. `dbask validate` can send a test request to find this out ahead of time.

## Known limits

- One question at a time, with no conversation memory. Follow-up questions need the earlier context repeated.
- Accuracy depends on the model you choose and on how clear your schema and `dbask.md` are. The [evals](/guide/evals) measure this; the published numbers are for MySQL only.
- Prompt-injection hardening is instructions to the model, which is a request, not a guarantee. The real protection is that the tools are read-only and limited.

## Where the code and tests are

- The loop and the prompt: `src/core/agent/agent.ts`. Tests: `tests/agent.test.ts`, `tests/agent-context.test.ts`, `tests/sdk-provider-steps.test.ts`.
- The query plan: `src/core/agent/query-plan.ts`. Tests: `tests/query-plan.test.ts`, `tests/agent-query-plan.test.ts`.
- The tools it calls: `src/core/tools/`. Tests: `tests/tools-registry.test.ts`.

# Configuration

dbask reads settings from the process environment and from `.env` files. The repository's `.env.example` is a full template. The setup wizard (`dbask init`) writes the file for you.

## Where settings come from

When the same variable is set in more than one place, the first of these wins:

1. Variables already in your environment (your shell, or the `env` block of an MCP client).
2. The file named by `DBASK_ENV_FILE`. It must exist.
3. `.env` in the current folder.
4. The global file: `~/.config/dbask/.env` (in the folder named by `XDG_CONFIG_HOME` if that is set), or `dbask\.env` inside the folder named by `APPDATA` on Windows.

Run `dbask init --global` to write the global file. With it, `dbask` works from any folder after a global install. `dbask validate` prints which files it read.

A relative path in `DBASK_POLICY_FILE`, `DBASK_AUDIT_LOG` or `DBASK_CONTEXT_FILE` that comes from an env file is relative to that file, not to the folder you run dbask in. The global file holds your credentials, so `init` creates it readable by you only.

Values in the process environment are used as given. The list below is checked against the configuration code, so every variable the code reads is documented here.

## AI provider

| Variable | Purpose | Default |
|---|---|---|
| `AI_PROVIDER` | One of `openrouter`, `google`, `groq`, `cerebras`, `ollama`, `deepseek`. | `openrouter` |
| `AI_MODEL` | Exact model ID accepted by the provider. | *required* |
| `OPENROUTER_API_KEY` | OpenRouter credential. | none |
| `GOOGLE_GENERATIVE_AI_API_KEY` | Google Gemini credential. | none |
| `GROQ_API_KEY` | Groq credential. | none |
| `CEREBRAS_API_KEY` | Cerebras credential. | none |
| `DEEPSEEK_API_KEY` | DeepSeek credential. | none |
| `OLLAMA_BASE_URL` | Ollama endpoint. | `http://localhost:11434/v1` |
| `AI_SITE_URL` | Optional OpenRouter app URL metadata. | none |
| `AI_SITE_NAME` | Optional OpenRouter app name metadata. | `dbask` |

Only the key for the selected provider is needed. See [AI providers](/guide/providers).

## Database

| Variable | Purpose | Default |
|---|---|---|
| `DATABASE_URL` | One connection URL, as given by hosted databases: `postgres://user:password@host:5432/dbname?sslmode=require`. It fills in the `DB_*` settings below; a `DB_*` variable that is set explicitly wins over the URL. See [Hosted databases](/guide/databases#hosted-databases-neon-supabase-and-others). | unset |
| `DB_DRIVER` | `mysql` (also MariaDB) or `postgres`. | `mysql` |
| `DB_HOST` | Hostname or IP. | `127.0.0.1` |
| `DB_PORT` | Port. Empty means the driver default. | `3306` for mysql, `5432` for postgres |
| `DB_SSL` | `disable`; `require` (encrypt, do not verify the certificate); or `verify-full` (encrypt and verify; set `NODE_EXTRA_CA_CERTS` for a private CA). | `disable` |
| `DB_NAME` | Database name. | *required* |
| `DB_USER` | Username. **Use a restricted read-only account.** | *required* |
| `DB_PASSWORD` | Password. Set it privately. | *required* |

See [Databases](/guide/databases).

## Limits

| Variable | Purpose | Default |
|---|---|---|
| `SQL_MAX_ROWS` | Maximum rows returned per query. | `500` |
| `SQL_QUERY_TIMEOUT_MS` | Per-query timeout in milliseconds. The query is cancelled on the server. | `10000` |
| `SQL_MAX_RESULT_BYTES` | Maximum result payload size in bytes. Reading stops when either this or `SQL_MAX_ROWS` is reached, so together they are the memory ceiling for one query. | `1048576` |
| `AGENT_MAX_STEPS` | Maximum agent loop steps (1 to 20). | `8` |
| `AGENT_QUERY_PLAN` | `on` requires a schema-checked [query plan](/guide/query-plan) before SQL runs; `off` skips it. | `off` |
| `SCHEMA_CACHE_TTL_MS` | Schema cache lifetime in milliseconds. | `300000` (5 minutes) |

Start from the `.env.example` values and tune against your own database. Higher limits increase both resource use and the amount of data exposed to the model.

## Access policy

Hide tables and columns from the model. See [Access policy](/guide/access-policy) for the rule syntax and what is and is not covered.

| Variable | Purpose | Default |
|---|---|---|
| `DBASK_POLICY_FILE` | Absolute path to a JSON file with `deny` and `allow` lists of `table` or `table.column` rules. dbask refuses to start if the file cannot be read or is invalid. | unset |
| `DBASK_DENY` | Comma-separated rules to hide, for example `users.email,audit_*`. Added to the file's `deny` list. | unset |
| `DBASK_ALLOW` | Comma-separated rules. When set, only these tables and columns are visible. Deny always wins. Combined with the file's `allow` list, only what both allow is visible. | unset |

## Audit log

| Variable | Purpose | Default |
|---|---|---|
| `DBASK_AUDIT_LOG` | Path of a file to append an [audit log](/advanced/audit-log) to: one JSON line for each question and each tool call. Off when unset. Use an absolute path for `dbask mcp`. If the file cannot be written, dbask stops, and later calls are refused instead of going unrecorded. | off |

## MCP server

| Variable | Purpose | Default |
|---|---|---|
| `DBASK_CONTEXT_FILE` | Path to the business context file (absolute, or relative to the working directory). Use it when the app that starts dbask does not run in your project folder, which is common for MCP clients. If it is set, the file must exist and not be empty, or dbask stops. | `dbask.md` in the working directory |
| `DBASK_MCP_CONTEXT` | `on` offers `dbask.md` to the connected MCP client as the `get_business_context` tool. It is sent to whichever AI app connects, so it is off by default. | `off` |

`dbask mcp` reads only the [database](#database), [limits](#limits) and [access policy](#access-policy) and [audit log](#audit-log) settings, and needs no AI provider. See [MCP server](/guide/mcp).

## Terminal and diagnostics

| Variable | Purpose | Default |
|---|---|---|
| `NO_COLOR` | Set to `1` to turn terminal colors off. | unset |
| `FORCE_COLOR` | Set to `1` to keep colors when output is piped. | unset |
| `SQL_AI_TRACE_JSON` | Set to `1` to print a machine-readable trace line for the [eval runner](/guide/evals). Not needed for normal use. | unset |

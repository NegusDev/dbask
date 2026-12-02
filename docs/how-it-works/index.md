# How it works

These pages explain how the main parts of dbask are built and why. They are written for contributors, for people deciding whether to trust dbask with a real database, and for anyone who wants to explain it to someone else. For setup and usage, see the [Guide](/guide/quickstart).

Each page follows the same outline: what the part is for (and what it deliberately does not do), the flow step by step, the rules that must always hold, what happens when something fails, its known limits, and where the code and tests are.

| Page | Covers |
|---|---|
| [Safety pipeline](/how-it-works/safety-pipeline) | Everything a query passes through before and while it touches your database. |
| [Access policy](/how-it-works/access-policy) | How tables and columns are hidden from the model, and why the check is conservative. |
| [Database adapters](/how-it-works/database-adapters) | Read-only sessions, timeouts and cancellation, and result limits on PostgreSQL, MySQL and MariaDB. |
| [Agent loop](/how-it-works/agent-loop) | How a question becomes an answer in the CLI and SDK. |
| [MCP server](/how-it-works/mcp-server) | How the same tools are offered to an AI app. |

## The big picture

dbask has one engine and three ways in.

1. **The engine** is a small set of tools: `list_tables`, `describe_table(s)`, `get_relationships`, `execute_query` and `explain_query`. Each tool checks its input, applies the safety rules, and talks to the database through an adapter.
2. **The CLI and the SDK** add an agent on top. It gives your question and the tools to an AI model from your chosen provider, and returns the model's answer.
3. **The MCP server** adds nothing on top. The AI app that connects (Claude Desktop, Zed, Cursor) brings its own model, and dbask only offers the tools.

Because every path goes through the same tools, every path gets the same safety rules. That is the main design decision, and the reason there is one place to review when something about safety changes.

## What dbask trusts

- **It does not trust the model.** Whatever SQL a model writes is checked as if a stranger wrote it.
- **It does not trust the data.** A value in a row can contain text aimed at the model. The model is told to treat rows as data, but that is only a request, so nothing important depends on it.
- **It trusts the database account.** A read-only account with only the access it needs is the strongest protection, and dbask's own checks are built to be a second line of defense behind it.

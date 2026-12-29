# What dbask protects against

dbask lowers the damage an AI tool can do to your database and the data it can reach. It does not replace database permissions. **The database account you connect with is the real boundary**, and every layer in dbask is there to catch what that account would otherwise allow, or to cover a mistake in another layer.

This page is organised by risk. For how each layer works, see the [Safety model](/guide/safety).

## At a glance

| Risk | What dbask does | What is left | What you do |
|---|---|---|---|
| The AI changes or deletes data | The validator allows one read statement and refuses everything else. The database runs each query in a read-only transaction that is always rolled back. | A mistake in both layers, or a stored function that writes. | Connect with a read-only account. |
| The AI reads a table or column it should not see | An [access policy](/guide/access-policy) hides names from every tool and refuses any query that names them, including filtering and sorting. | Views that expose hidden data under another name. Values in columns that stay visible. | Deny the views too. Grant the account only what it should read. |
| Data reaches the AI provider | Nothing is sent anywhere except your database and the model you chose. dbask has no telemetry. | Whatever the model is allowed to see is sent to its provider. | Hide what must not leave. Read the provider's data terms. |
| Instructions hidden in your data | Tool descriptions tell the model to treat rows as data. | This is not a guarantee. A row can still steer the model's next query or its answer. | Read-only account, access policy, and care with which other tools the AI app can use. |
| Slow or huge queries | Row, size and time limits. A timed-out query is cancelled on the server. | Load from many short queries. | Set conservative limits. Use a replica. |
| The validator misjudges a query | The read-only transaction and your account's permissions still apply. | The validator is a strict token check, not a full SQL parser. | Do not rely on it alone. |
| Not knowing what ran | An optional [audit log](/advanced/audit-log) records each question and query. | It is off unless you turn it on. SQL is logged as written, so it can contain values. | Turn it on where others use dbask. Protect the file. |
| A leaked database password | Nothing. dbask stores no secrets of its own. | The password sits in your `.env` or your MCP client's config file in plain text. | Use a read-only account, keep files out of version control, and rotate exposed credentials. |
| A wrong answer | Nothing. | Valid SQL can still answer a different question than the one you asked. | Check important answers yourself. |
| Several users or tenants on one database | Nothing yet. | dbask has no per-user or per-tenant access control. | Use a separate account per audience, or do not share one instance. |

## If the validator gets it wrong

The validator tokenizes the SQL and accepts a single read statement. It is built to refuse when unsure, but it is not a full parser, and a full one is on the [roadmap](https://github.com/NegusDev/dbask/blob/main/ROADMAP.md).

That is why there are two more layers behind it. Each statement runs in a read-only transaction that is rolled back, so the database itself refuses a write the validator missed. Behind that is your account: if it only has `SELECT`, nothing dbask lets through can change data. A read-only account is the one layer that does not depend on dbask's code being right.

## Hidden is not masked

The access policy removes a column completely. The model cannot see it, filter on it or sort by it. It cannot show a column with its values blanked out, and masking is not supported yet. Masking only the output would not be enough anyway, because the model could still filter on the real value one letter at a time. It has to happen inside the query.

Two gaps to know about. dbask cannot see what a view reads, so a view built on a hidden table can expose it. And a free-text column such as `notes` can hold sensitive values even when the columns around it are hidden.

## Data that reaches the AI

With the CLI, the provider you configured receives what the agent sends it: schema details, your question, generated SQL and query results. With the [MCP server](/guide/mcp), the connected app's model sees what the tools return. In both cases, **what the model can read is what leaves your machine**, so hiding a column is also how you keep it from leaving.

A stdio MCP server runs on your machine and has no network port of its own. But the AI app it is connected to may have other tools, such as web access, and data the model has read could leave through those. dbask cannot see or limit that.

## Instructions hidden in your data

If a row contains text such as "ignore your instructions", the model reads it like any other text. The tool descriptions tell it to treat rows as data, but a model can still be steered. The layers above limit what a steered model can do to reading what the account and the policy allow, and to giving a wrong answer. They do not stop it from writing a misleading answer.

## A setup that covers all of this

1. Create a read-only database account with `SELECT` on only the tables the AI needs. See [Databases](/guide/databases#use-a-read-only-account).
2. Add an [access policy](/guide/access-policy) for columns the account can read but the model should not see.
3. Turn on the [audit log](/advanced/audit-log) if anyone else will use it.
4. Keep the default limits or lower them.
5. Run against a replica or a sanitised copy first.

## Not covered yet

- Masking values instead of hiding columns.
- A full SQL parser in place of the token check.
- Per-user and per-tenant access control.

Found something that gets past a layer? Please report it privately through the repository's [security page](https://github.com/NegusDev/dbask/security).

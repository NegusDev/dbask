# Access policy

An access policy hides tables and columns from the model. Point dbask at a replica of a production database and keep `users.email`, password hashes or audit logs out of reach of the model and your AI provider.

::: warning Defense in depth, not a boundary
The policy is enforced by dbask, which checks SQL text without a full SQL parser. It is conservative and refuses anything it cannot prove safe, but the only guarantee is the database itself. For sensitive data, also use a database account that cannot read those columns. See [Make the database enforce it](#make-the-database-enforce-it).
:::

## Quick start

Hide a few things with one environment variable:

```bash
DBASK_DENY=users.email,users.password_hash,audit_log
```

Or keep the rules in a file, which is easier to review and commit:

```json
{
  "deny": ["users.email", "users.password_hash", "*.api_token", "audit_*"]
}
```

```bash
DBASK_POLICY_FILE=/absolute/path/to/dbask.policy.json
```

Both work the same way in the CLI, the SDK and the [MCP server](/guide/mcp). For an MCP client, put the variables in the server's `env` block next to the `DB_*` settings:

```json
"env": {
  "DB_DRIVER": "postgres",
  "DB_NAME": "shop",
  "DB_USER": "readonly",
  "DB_PASSWORD": "...",
  "DBASK_POLICY_FILE": "/home/me/shop/dbask.policy.json"
}
```

The file path must be absolute. dbask does not look for the file in the working directory, because an MCP client can start it from anywhere.

## Rules

A rule is `table` or `table.column`. `*` matches any run of characters, case is ignored, and schema names are not part of a rule.

| Rule | Meaning |
|---|---|
| `audit_log` | Hide the whole table. |
| `users.email` | Hide one column. |
| `audit_*` | Hide every table that starts with `audit_`. |
| `*.password*` | Hide every column whose name starts with `password`, in any table. |
| `*.api_token` | Hide a column with this name in every table. |

### Deny and allow

`deny` lists what to hide. `allow` is the opposite: when it is present, **only** what it lists is visible, and everything else, including tables added later, stays hidden.

```json
{
  "allow": ["students", "classes", "fee_balances", "teachers.name"],
  "deny": ["students.national_id"]
}
```

- `"students"` allows the whole table. `"teachers.name"` allows only that column of the table, so the other `teachers` columns stay hidden.
- **Deny always wins.** `students.national_id` stays hidden even though `students` is allowed.
- Use `deny` when most of the schema is fine and a few things are secret. Use `allow` when you would rather opt tables in, so a new table is hidden until you add it.

`DBASK_ALLOW` is the environment version of `allow`:

```bash
DBASK_ALLOW=students,classes,fee_balances
```

### Combining sources

You can use the file, `DBASK_DENY` and `DBASK_ALLOW` together. **Every source can only narrow access, never widen it.** Deny lists are joined. If more than one source has an allow list, only what all of them allow stays visible. A stray environment variable can therefore never reopen something the file hides.

### Fail closed

If `DBASK_POLICY_FILE` is set but the file is missing, is not valid JSON, or contains anything other than `deny` and `allow` (a typo like `"denny"`, for example), dbask refuses to start. It never falls back to running without a policy. An empty `allow` list is an error too, because it would hide everything.

## What the model sees

- `list_tables` and the agent's schema overview leave out hidden tables.
- `describe_table` and `describe_tables` leave out hidden columns. Asking about a hidden table gives a clear error that names the policy.
- `get_relationships` leaves out any foreign key that touches a hidden table or column, so the model cannot discover a join into hidden data.
- `execute_query` and `explain_query` check the SQL before it reaches the database.

## What a query check rejects

The SQL check looks at every name in the query. It refuses a query when it cannot be sure that no hidden table or column is read:

| Query | Why it is refused |
|---|---|
| `SELECT email FROM users` | Names a hidden column. |
| `SELECT COUNT(*) FROM users WHERE email LIKE 'a%'` | Names a hidden column, even though it returns no email. Filtering would leak it one letter at a time. |
| `SELECT * FROM users`, `SELECT u.* FROM users u` | `*` would include the hidden columns. List the columns instead. `COUNT(*)` is fine. |
| `SELECT ... FROM users NATURAL JOIN orders` | Joins on every shared column, hidden ones included. Use `ON`. |
| `SELECT * FROM audit_log` | Names a hidden table. |
| `SHOW COLUMNS FROM users`, `DESCRIBE users` | List hidden columns. Use `describe_table`. |
| `SELECT ... FROM information_schema.columns` | System catalogs list every name. On PostgreSQL this includes `pg_catalog` tables such as `pg_attribute`. |
| `SELECT users FROM users` (PostgreSQL) | A whole-row reference returns every column. |

Every refusal says that the access policy did it, so the model can tell you the data is restricted instead of guessing or reporting a broken query:

```
Table "audit_log" is hidden by the access policy and cannot be queried. This is a restriction
set by whoever runs this database, not a missing object. Do not try to read it another way;
tell the user that this data is restricted.
```

```
Column "users.email" is hidden by the access policy and cannot be read, filtered or sorted on. ...
Use only the columns that describe_table lists.
```

The error repeats a name the model itself wrote, so it reveals nothing new. It does confirm that a table or column with that name exists, which is why `describe_table` never lists hidden names in the first place. For refusals caused by how a query is written (`SELECT *`, `NATURAL JOIN`) the message says what to change, and the model usually retries with explicit columns.

**Some safe queries are refused on purpose.** The check works on names, not on a full parse. If `users.email` is hidden and a query also uses a column called `email` from a different table while `users` is in the query, it is refused. A false rejection costs one retry. A miss would leak data, so the check errs on the side of refusing.

## Check what is exposed

`dbask validate` applies the policy to your real schema and shows the result:

```
[ok]   Access policy: 3 rules. Visible tables (12): users, orders, ... Hidden tables (1): audit_log. Hidden columns (2): users.email, users.password_hash.
```

It warns about rules that match nothing. That is usually a typo (`users.emial`), and a typo in a deny rule silently leaves data visible.

## What it does not cover

- **Views.** dbask cannot see what a view reads. A view built on `users` can expose `users.email` under another name. Deny the view too, or deny it by pattern (`v_users*`).
- **Stored functions.** A function the database account can run may read hidden data. Do not grant `EXECUTE` on functions you do not trust.
- **Visible data.** Free-text columns such as notes or comments can contain sensitive values even when other columns are hidden.
- **`dbask.md`.** It is plain text you write and it is sent to the model as written. Do not mention hidden names in it.
- **Masking.** The policy hides columns completely. Showing a masked value (`***`) instead is not supported yet. A mask applied only to the output would not stop the model from filtering on the real value one letter at a time, so it needs to be done inside the query.

Whatever the model is allowed to see is sent to your AI provider. Hiding a column also keeps it out of the provider's logs.

## Make the database enforce it

A database account that cannot read the columns is a boundary the model cannot argue with. `dbask grants` writes the SQL for it from your policy:

```bash
dbask grants > dbask_ro.sql          # default account name: dbask_ro
dbask grants --user reader --host '10.0.0.%'   # MySQL: restrict where it can connect from
```

It connects with your `DB_*` settings, reads the table and column names, applies the same policy, and prints `CREATE USER` (MySQL, MariaDB) or `CREATE ROLE` (PostgreSQL) followed by `GRANT SELECT` for each visible table, per column where some are hidden:

::: code-group

```sql [MySQL / MariaDB]
CREATE USER 'dbask_ro'@'%' IDENTIFIED BY '<choose-a-password>';
GRANT SELECT ON `shop`.`orders` TO 'dbask_ro'@'%';
GRANT SELECT (`id`, `name`) ON `shop`.`users` TO 'dbask_ro'@'%';
```

```sql [PostgreSQL]
CREATE ROLE "dbask_ro" LOGIN PASSWORD '<choose-a-password>';
GRANT CONNECT ON DATABASE "shop" TO "dbask_ro";
GRANT USAGE ON SCHEMA "public" TO "dbask_ro";
GRANT SELECT ON "public"."orders" TO "dbask_ro";
GRANT SELECT ("id", "name") ON "public"."users" TO "dbask_ro";
```

:::

Things to know:

- **It never runs the SQL.** Read it, replace `<choose-a-password>`, and run it yourself as an administrator. dbask never sets or sees the new password.
- **Run it with an account that can see the schema.** PostgreSQL only lists tables the connecting account can already read.
- **New tables are not covered.** That is the safe default. Run `dbask grants` again after the schema changes; if the account already exists, use only the `GRANT` lines.
- **Then point dbask at the new account** (`DB_USER` and `DB_PASSWORD`, or `DATABASE_URL`).
- Without a policy it grants everything visible, and says so.
- Views, row-level security, and column grants through roles are not modeled. Check the result with the new account.

Use both: the grants as the boundary, and the policy so the model never sees names it cannot use. See [Databases](/guide/databases#use-a-read-only-account) for creating the account.

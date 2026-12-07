# Databases

| Database | Status |
|---|---|
| MySQL / MariaDB | Available. Tables, views, and MariaDB system-versioned tables. |
| PostgreSQL | Available. Tables, partitioned tables, views, materialized views, and schemas. |
| SQLite | Not in 0.2.0. |
| Others | Implement the `DatabaseAdapter` interface from the [SDK](/guide/sdk). |

Set `DB_DRIVER` to `mysql` (MariaDB uses the same driver) or `postgres`. Connection settings are in [Configuration](/guide/configuration#database).

## Hosted databases (Neon, Supabase and others)

Hosted databases give you one connection URL. Paste it into `DATABASE_URL`:

```bash
DATABASE_URL=postgresql://app_user:password@ep-cool-123.us-east-2.aws.neon.tech/neondb?sslmode=require
```

dbask reads the driver, host, port, user, password and database name from it, and `sslmode` for TLS. In an MCP client, put it in the server's `env` block like any other setting:

```json
"env": {
  "DATABASE_URL": "postgresql://app_user:password@ep-cool-123.us-east-2.aws.neon.tech/neondb?sslmode=require"
}
```

- **Schemes:** `postgres://`, `postgresql://`, `mysql://` and `mariadb://`.
- **TLS:** `sslmode` (or `ssl-mode`, or `ssl=true`) maps to `DB_SSL`. `disable`, `require` and `verify-full` are supported, and `verify-ca` is treated as `verify-full`. `allow` and `prefer` are refused, because they can quietly fall back to an unencrypted connection. Without any of these, TLS is off, which hosted databases refuse.
- **Special characters:** a user or password containing `@`, `/`, `#`, `:` or `%` must be percent-encoded (`@` becomes `%40`).
- **Other parameters** such as `channel_binding` or `application_name` are ignored.
- **Explicit settings win.** If you also set `DB_HOST`, `DB_SSL` or another `DB_*` variable, that value replaces the one in the URL. `DB_DRIVER` must match the URL's scheme.
- **Use a read-only role.** Create one in the provider's console, and do not use the owner role. See below.

The URL contains the password, so treat it like one: do not commit it, and keep it out of shared configuration files.

For **Neon**, copy the connection string from the dashboard. Use the *direct* host (without `-pooler`) if you see timeout or transaction errors; the pooled host has not been tested with dbask. For **Supabase**, use the **Session pooler** string (*Connect* → *Session pooler*): host `aws-<n>-<region>.pooler.supabase.com`, port `5432`, user `postgres.<project-ref>`, and `?sslmode=require`. Do not use the *Direct connection* host (`db.<ref>.supabase.co`): it is IPv6-only unless you buy the IPv4 add-on, so it fails with `ENETUNREACH` on most home and office networks. Transaction mode (port `6543`) has not been tested with dbask. Connect with a read-only role.

## Use a read-only account

Create a dedicated user with only the privileges dbask needs: `SELECT` on the tables it may see. Do not give it access to unrelated databases, sensitive tables or columns.

```sql
-- MySQL / MariaDB
CREATE USER 'dbask_ro'@'%' IDENTIFIED BY 'a-strong-password';
GRANT SELECT ON your_database.* TO 'dbask_ro'@'%';
```

```sql
-- PostgreSQL
CREATE ROLE dbask_ro LOGIN PASSWORD 'a-strong-password';
GRANT CONNECT ON DATABASE your_database TO dbask_ro;
GRANT USAGE ON SCHEMA public TO dbask_ro;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO dbask_ro;
```

Adjust the host part and schema names to your setup. A read-only account is one layer; see the [Safety model](/guide/safety) for the others.

## Differences between the adapters

| | MySQL / MariaDB | PostgreSQL |
|---|---|---|
| Read-only enforcement | `READ ONLY` session and transaction, always rolled back | `READ ONLY` transaction, always rolled back |
| Timeout | Query is cancelled on the server with `KILL QUERY` | `statement_timeout` |
| Large results | Fetched fully, then limited to `SQL_MAX_ROWS` | Streamed through a cursor, so oversized results are never fully loaded |
| Multiple statements | Refused by the SQL validator | Refused by the validator and by the server (extended protocol) |
| Views | Listed | Listed, including materialized views |

Results that hit the row or size limit are flagged `truncated`, and the agent is told not to present them as complete.

## Foreign keys

The agent plans joins from **declared** foreign keys. If your database relies on undeclared relationships (common in older systems), say so in [dbask.md](/guide/context), because dbask cannot discover them.

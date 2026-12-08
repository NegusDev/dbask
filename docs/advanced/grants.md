# Restricted database account (`dbask grants`)

::: tip Optional
You do not need this to use dbask. dbask already opens a read-only session and checks every query. Reach for this page when the database holds data you must keep out of reach, such as emails, password hashes or payment details, and you want the database itself to refuse it.
:::

An [access policy](/guide/access-policy) is enforced by dbask, which reads SQL text. A database account that simply cannot read those columns is a stronger boundary: no query, model mistake or bug in dbask can get past it.

## When it is worth doing

- You are pointing dbask at a production database or a replica of one.
- The database holds personal or financial data.
- Other people will use the setup, and you want it safe without trusting everyone to configure it correctly.

If you use a throwaway or sample database, skip this.

## Generate the SQL

`dbask grants` writes the SQL for it from your policy:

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

## Things to know

- **It never runs the SQL.** Read it, replace `<choose-a-password>`, and run it yourself as an administrator. dbask never sets or sees the new password.
- **Run it with an account that can see the schema.** PostgreSQL only lists tables the connecting account can already read.
- **New tables are not covered.** That is the safe default. Run `dbask grants` again after the schema changes; if the account already exists, use only the `GRANT` lines.
- **Then point dbask at the new account** (`DB_USER` and `DB_PASSWORD`, or `DATABASE_URL`).
- Without a policy it grants everything visible, and says so.
- Views, row-level security, and column grants through roles are not modeled. Check the result with the new account.

## Related

- [Access policy](/guide/access-policy): what the policy hides and how to write rules.
- [Databases](/guide/databases#use-a-read-only-account): creating a read-only account by hand.
- [How the access policy works](/how-it-works/access-policy#how-dbask-grants-works).

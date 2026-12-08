# Database adapters

## Purpose

An adapter is the only code that talks to a database. It lists tables, describes them, runs a statement under the safety limits, and explains a query. There is one for PostgreSQL and one for MySQL and MariaDB. It does not decide what SQL is allowed; the [safety pipeline](/how-it-works/safety-pipeline) does that before the adapter is called, and the adapter is the layer that still protects you if that check misses something.

## The flow for one statement

**PostgreSQL**

1. Take a connection from the pool and open `BEGIN READ ONLY`.
2. Set `statement_timeout` for this transaction only, so a slow query is cancelled by the server.
3. Run the statement through a cursor and read at most `maxRows + 1` rows. The extra row only tells the adapter that the result was cut.
4. Apply the byte limit, `ROLLBACK`, and release the connection.

**MySQL and MariaDB**

1. Take a pooled connection and set the session read-only (`SET SESSION TRANSACTION READ ONLY`), then open `START TRANSACTION READ ONLY`.
2. Start the query and a timer for `SQL_QUERY_TIMEOUT_MS`.
3. Read the result as a stream, row by row, counting rows and bytes against `SQL_MAX_ROWS` and `SQL_MAX_RESULT_BYTES` as they arrive. MySQL has no cursor to fetch from, so the server keeps sending rows; reading as a stream is what lets us stop. When a limit is reached, stop reading, destroy the connection (it still has unread rows queued), send `KILL QUERY` for it from a separate connection, and return the rows so far, flagged `truncated`.
4. If the timer fires first, send `KILL QUERY` the same way. If the kill fails, or the server does not respond within 3 seconds, destroy the connection so the pool can recover.
5. Otherwise `ROLLBACK` and release the connection.

## Rules that always hold

- **Every statement is read-only on the server.** PostgreSQL refuses writes inside a read-only transaction. On MySQL the session is set read-only as well as the transaction, because a DDL statement commits implicitly and a transaction-level setting alone would not stop it.
- **Every statement is rolled back.** Nothing a statement does can persist.
- **A timeout cancels the query.** Before this was added, a timed-out MySQL query kept running and kept its connection busy, so a few timeouts in a row could stall every later query.
- **A late result counts as a timeout.** MySQL 8 can return a half-finished result for a killed query without an error. If the timer had already fired, the result is treated as a timeout and thrown away.
- **A connection that might be in a bad state is not reused.** If rollback fails, or the query had to be abandoned, the connection is destroyed instead of going back to the pool.

## When something fails

- **Timeout:** `Query timed out after N ms and was cancelled.`
- **Cannot connect or lost connection:** the error goes back to the model as a tool error, and `dbask validate` shows the cause up front.
- **Result too big:** rows are cut at the limit and the result is flagged `truncated`.

## Known limits

- The memory a query can use is bounded by the smaller of the row limit and the byte limit. Raising both raises the ceiling: `SQL_MAX_ROWS=100000` with `SQL_MAX_RESULT_BYTES=200000000` allows roughly 200 MB for one query.
- MySQL sends rows in blocks of about 16 KB, so for a query that produces rows slowly (heavy per-row work), the first rows arrive when the first block fills, not one by one.
- A single very large row (a big `BLOB` or `LONGTEXT`) is still read whole. The server's `max_allowed_packet` setting caps this in practice.
- Stopping early costs one extra connection to send the cancel and a new connection for the pool afterwards. That is paid only when a result is cut off.
- A read-only transaction does not stop a read from being expensive. The timeout does.
- dbask has not been tested against PgBouncer-style poolers that run in transaction mode.

## Where the code and tests are

- PostgreSQL: `src/database/postgres/adapter.ts`. Tests: `tests/postgres-adapter.test.ts`.
- MySQL and MariaDB: `src/database/mysql/adapter.ts`. Tests: `tests/mysql-adapter.test.ts` (timeouts, killed queries, writes and DDL refused, reused connections still refuse writes).
- Result limits shared by both: `tests/result-limits.test.ts`.
- Both adapters implement the `DatabaseAdapter` interface, which is also how you plug in your own.

The adapter tests that need a real database run in CI against PostgreSQL 16, MySQL 8.4 and MariaDB 11.

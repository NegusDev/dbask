# Roadmap

Released: 0.2.2. This is a list of planned work, not a promise: scope and order can change. To suggest something, open an issue.

## Shipped in 0.2.0

- [x] MCP server (`dbask mcp`)
- [x] Documentation site
- [x] SDK stability tiers
- [x] Read-only sessions and server-side timeout cancellation on MySQL and MariaDB
- [x] PostgreSQL, MySQL and MariaDB views
- [x] Automated dependency updates

## Shipped in 0.2.1

- [x] Hide tables and columns from the model, and block them in SQL
- [x] `dbask grants`: print database `GRANT` statements that match the policy
- [x] `DATABASE_URL` support and a hosted-databases guide (Neon, Supabase)
- [x] Bound MySQL result size while reading
- [x] README for `examples/nextjs`

## Shipped in 0.2.2

- [x] Audit log of questions, SQL and rejected queries (optional)
- [x] Global settings file, so `dbask` works from any folder
- [x] `DBASK_CONTEXT_FILE`: set where the business context file lives
- [x] Listing in the official MCP Registry
- [x] PostgreSQL accuracy results (plan off)

## Next (0.2.x)

- [ ] Mask column values
- [ ] Policy as an SDK option, per session
- [ ] `dbask doctor`: check the database account against the policy
- [ ] MCP setup guides for more clients
- [ ] PostgreSQL accuracy results with the query plan on
- [ ] Buy the `dbask.dev` domain and move the docs to it

## Later (0.3 and beyond)

- [ ] Local HTTP API (`dbask serve`)
- [ ] Ollama and other local models
- [ ] Stricter SQL checks based on a full SQL parser
- [ ] SQLite
- [ ] Harder benchmark and prompt-injection tests (currently paused)

## Release checklist

1. `pnpm typecheck`, `pnpm test`, `pnpm build`, `pnpm smoke`, `pnpm pack:check`.
2. Changelog entry with upgrade notes and link references.
3. Tag `vX.Y.Z` matching `package.json`; confirm the publish with `npm view @negusdev/dbask version`.
4. Install the published package on a clean machine and run `dbask --version`, `dbask validate`, one question, and `dbask mcp` in a client.

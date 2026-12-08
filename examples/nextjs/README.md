# dbask in a Next.js app

A small example of using the [dbask](https://github.com/NegusDev/dbask) SDK from a Next.js App Router project: a page with a question box, and an API route that turns the question into a read-only database lookup and returns a plain-language answer.

It shows the whole SDK path in one file, so you can copy it into your own app.

```
browser  ──POST {question}──▶  app/api/dbask/route.ts  ──▶  dbask Agent  ──▶  your database
   ▲                                                              │
   └──────────────── { answer } ◀─────── AI provider ◀────────────┘
```

| File | What it does |
|---|---|
| `app/dbask/page.tsx` | The page at `/dbask`: a question box, example questions, and the answer. |
| `app/api/dbask/route.ts` | `POST /api/dbask`. Validates the question, runs the dbask `Agent`, returns `{ answer }`. |
| `app/page.tsx` | The default create-next-app home page. Ignore it. |

## Run it

You need Node 22 or newer, a database dbask supports (MySQL, MariaDB or PostgreSQL), and an API key for one AI provider.

```bash
pnpm install
cp ../../.env.example .env.local      # then edit it
pnpm dev
```

Open <http://localhost:3000/dbask> and ask something about your data.

Next.js loads `.env.local` into the server's environment, and dbask reads its settings from there. At minimum:

```bash
# AI provider
AI_PROVIDER=openrouter
AI_MODEL=<a model id your provider accepts>
OPENROUTER_API_KEY=<key>

# Database: either one connection URL...
DATABASE_URL=postgresql://dbask_ro:password@host:5432/mydb?sslmode=require

# ...or the individual settings
# DB_DRIVER=mysql
# DB_HOST=127.0.0.1
# DB_NAME=mydb
# DB_USER=dbask_ro
# DB_PASSWORD=...
```

Every setting is listed in the [configuration reference](https://negusdev.github.io/dbask/guide/configuration). Use a database account that can only read what the app should show; [`dbask grants`](https://negusdev.github.io/dbask/guide/access-policy#make-the-database-enforce-it) prints the SQL for one.

## How the route works

```ts
const config = loadConfig();                        // reads DB_*, AI_*, SQL_* from the environment
const database = createDatabaseAdapter(config.database);
const provider = createAiProvider(config.ai);

const agent = new Agent(
  provider,
  { database, safety: config.safety },              // read-only, row, byte and time limits
  { maxSteps: config.agent.maxSteps, responseMode: "natural" },
);

const result = await agent.ask(question);           // result.text is the answer
```

`responseMode: "natural"` gives a business-friendly answer. Use `"technical"` to include the SQL that ran, or `"debug"` for tool diagnostics. See the [SDK guide](https://negusdev.github.io/dbask/guide/sdk).

Every query goes through dbask's safety pipeline before it reaches the database: only read statements pass, the session is read-only, and results are cut off at the row and byte limits. See [How it works](https://negusdev.github.io/dbask/how-it-works/safety-pipeline).

## Hide tables and columns

To keep sensitive data away from the model (and from your AI provider), set a policy in `.env.local`:

```bash
DBASK_DENY=users.email,users.password_hash,payments
```

Then pass it to the agent. This example does not do that yet, so add `accessPolicy` to the context in `route.ts`:

```ts
import { Agent, loadAccessPolicy /* ... */ } from "@negusdev/dbask";

const agent = new Agent(
  provider,
  { database, safety: config.safety, accessPolicy: loadAccessPolicy() },
  { /* ... */ },
);
```

This needs dbask 0.2 or newer. `loadAccessPolicy` and `accessPolicy` are marked experimental. See the [access policy guide](https://negusdev.github.io/dbask/guide/access-policy).

## Before using this for real

This is an example, not a finished feature. Know these limits first:

- **No authentication.** Anyone who can reach `/api/dbask` can ask your database questions and spend your AI credits. Put your own auth in front of the route.
- **A new connection pool per request.** The route creates a database adapter on every call and does not close it (the `close()` call is commented out). That is fine for trying it out, but under real traffic create one adapter at module level and reuse it.
- **Server only.** The route runs on the Node.js runtime. Do not import `@negusdev/dbask` into client components, and do not expose your keys to the browser.
- **Answers can be wrong.** dbask checks that SQL is safe, not that the model's answer is right. For anything that matters, show the SQL (`responseMode: "technical"`) so people can check it.

## Troubleshooting

- **The answer says `Cannot reach the database: ...`** (dbask 0.2.1 and newer). The database is unreachable or rejected the login. Common causes: wrong host or port, TLS required (`DB_SSL=require` or `?sslmode=require`), a wrong password, or Supabase's direct host, which is IPv6-only: use its Session pooler string. See [troubleshooting](https://negusdev.github.io/dbask/guide/troubleshooting).
- **"Unable to process your database question."** The route hides errors from the browser. Look for `DBAsk error:` in the server log. Often a required setting is missing from `.env.local`. Restart `pnpm dev` after editing it.
- **`next build` cannot fetch fonts.** The layout uses Google Fonts through `next/font`; build with network access, or switch to `next/font/local`.

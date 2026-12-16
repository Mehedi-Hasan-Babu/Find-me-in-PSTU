# Find me in PSTU

Real-time, roll-number-verified, **100% anonymous** 1-on-1 chat for students of
Patuakhali Science and Technology University (PSTU).

> **Renaming:** the product name lives in one file — `src/lib/brand.ts`. Change
> `BRAND_NAME` / `BRAND_HIGHLIGHT` there and the browser tab, header lockup, intro
> headline and empty-state splash all follow.

No profiles. No avatars. No persistent chat history. Rooms are destroyed the moment a
conversation ends.

---

## 0. Deploying

### Can I host this on Vercel?

**Not as-is.** Vercel will build and serve the pages fine, but matchmaking will break, and
it breaks silently in exactly the way that is hardest to debug.

Here is the specific problem:

```
src/lib/relay.ts
  private users     = new Map<string, User>()   // who is online
  private rooms     = new Map<string, Room>()   // active 1-on-1 chats
  private queue     = new Map<string, string>() // FIFO matchmaking line
  private listeners = new Map<string, Set<Send>>()
  ...
  const relay = g.__pstuRelay ?? (g.__pstuRelay = new Relay());  // globalThis singleton
```

All matchmaking state lives **in the memory of one Node process**. That is a deliberate
design choice (see below), but Vercel runs route handlers as **stateless functions that
scale horizontally** — there is no shared process and no way to pin one.

| Symptom on Vercel | Cause |
| --- | --- |
| Two students never match | `POST /api/relay` (user A) and the SSE stream (user B) are served by **different instances**, each with its own empty queue. `drain()` pairs nobody. |
| Online count is wrong (stuck at 1, or flickers) | Every instance reports only *its own* listeners to `GET /api/presence`. |
| Chats vanish mid-conversation | A scale-out event moves the next request to a different instance, which has never heard of that `roomId`. |
| Demo partner appears then disappears | Same instance hop — the room only exists on the instance that created it. |

To be precise about what is *not* the problem: Vercel **does** support streaming responses
and SSE, and a single 20 s long-poll is well inside its execution limits. Transport is not
the issue. **Shared mutable state is.** No amount of `maxDuration` or `vercel.json` tuning
fixes it.

There is also a reason not to "fix" it by moving state to Postgres: this app's central
promise — and the original requirement — is that **no message is ever written to disk**.
Rooms are deleted from memory the moment a chat ends, and nothing survives. Backing rooms
and transcripts with a database table on a third-party host would contradict the anonymity
guarantee the product is built on.

### So where should it run?

Anywhere that keeps **one long-lived Node process** alive. Zero code changes required —
a `Dockerfile` is included.

| Host | How |
| --- | --- |
| **Railway** | New Project → Deploy from GitHub. Railway detects the `Dockerfile`. Add a Postgres plugin and set `DATABASE_URL` + `AUTH_PEPPER`. |
| **Render** | New → Web Service → Docker. Add a managed Postgres instance. Set the two env vars. |
| **Fly.io** | `fly launch` → `fly deploy`. Attach Fly Postgres: `fly postgres create && fly postgres attach`. |
| **Google Cloud Run** | `gcloud run deploy --source .` — Cloud Run keeps a container instance warm and supports SSE. |
| **VPS (Hetzner/DO)** | `docker build -t pstu-anon . && docker run -d -p 3000:3000 --env-file .env pstu-anon`, then put Caddy or nginx in front for TLS. |

Local, exactly as the container runs it:

```bash
docker build -t pstu-anon .
docker run --rm -p 3000:3000 --env-file .env pstu-anon
# or without Docker:
npm run build && npm start
```

### Environment variables

| Key | Required | Purpose |
| --- | --- | --- |
| `DATABASE_URL` | yes | Any Postgres 14+. Holds **only** roll-number hashes and abuse reports. |
| `AUTH_PEPPER` | strongly recommended | Secret mixed into the roll-number SHA-256. `openssl rand -hex 32`. |
| `DEMO_FALLBACK_MS` | no | Queue wait before the demo partner joins. Default `4000`. |
| `NEXT_OUTPUT` | no | Set to `standalone` by the Dockerfile. Leave unset otherwise. |

### Notes for the host you pick

- **One instance.** If your host offers autoscaling, keep the relay at **1 replica / 0 max
  scale-to-zero**. Scaling to 2 replicas reintroduces exactly the Vercel problem. On Cloud
  Run set `max-instances=1`; on Fly set `[env]` + `min_machines_running = 1` and stay on one
  machine.
- **Streaming.** SSE needs the proxy in front of the app to not buffer responses. Railway,
  Render, Fly and Cloud Run work out of the box. On a VPS, disable response buffering for
  the stream route (`proxy_buffering off;` in nginx) — the route already sends
  `X-Accel-Buffering: no`.
- **Idle reaping.** Some platforms recycle containers that look idle. The app sends an SSE
  heartbeat every 12 s and a background timer runs every 20 s, which is normally enough to
  look alive; a TCP-level keepalive on the platform side removes any doubt.
- **Region.** Put the relay and the Postgres instance in the same region — the only database
  traffic is a hash upsert on login and a report insert.

### If you genuinely must use Vercel

Then the relay has to become stateless, and that is a real migration, not a config change:

1. **Presence + queue + rooms → Postgres**, with the FIFO queue drained via
   `SELECT … FOR UPDATE SKIP LOCKED` so competing instances cannot pair the same two
   students twice.
2. **Cross-instance event delivery** via Postgres `LISTEN/NOTIFY` (one dedicated client per
   instance, fanned out to its local SSE sockets) or a managed pub/sub layer such as
   Upstash Redis, Pusher or Ably.
3. **Message fan-out** moves to that same pub/sub layer, because rooms no longer live in
   one process.
4. Accept the trade-off above: chat content would pass through (or rest in) shared
   infrastructure, weakening the "nothing on disk" guarantee.

That is roughly a rewrite of `src/lib/relay.ts`. It is the right architecture for a
large multi-region deployment — but for a single-university chat app, one small container
is cheaper, simpler, faster, and more private.

---

## 1. Stack

| Layer | Choice |
| --- | --- |
| Framework | Next.js 16 (App Router, Route Handlers, RSC where useful) |
| Real-time | **Server-Sent Events** uplink + `POST` actions (no extra server process, no WS dependency) |
| State engine | In-process singleton (`src/lib/relay.ts`) — presence, FIFO queue, ephemeral rooms |
| Database | PostgreSQL + Drizzle ORM (aggregate eligibility + abuse reports only) |
| Styling | Tailwind v4 tokens driven by CSS custom properties (dark ⇄ light) |
| Icons / motion | `lucide-react`; motion is plain CSS only — no animation library ships |

### Why SSE instead of WebSockets — and what happens when SSE fails

The relay is a *one-to-many push* problem: the server pushes presence, match, typing,
message and receipt events to each client; clients only ever send small `POST`s. SSE gives
that for free on every browser, survives the Next.js route-handler model (a custom
`server.ts` would be required to hold a WS socket open), auto-reconnects with backoff, and
costs less bandwidth than a WS upgrade + ping/pong framing.

**Two transports, one event handler.** Proxies and reverse tunnels frequently buffer or
block `text/event-stream`, so the client does not put all its faith in one connection:

| | SSE (default) | Long-poll (fallback) |
| --- | --- | --- |
| Trigger | — | stream not open after **6 s**, or `EventSource` reaches `CLOSED` |
| Request | one long-lived `GET /api/relay/stream` | looping `POST /api/relay {type:"poll", timeout:20000}` |
| Server | `attach` / `detach` + `emitTo` | `waiters` map — the request parks until an event arrives |

Both feed the same `handleEvent()` switch in `src/lib/useRelay.ts`, so behaviour is
identical. Events that arrive while nobody is attached are held in a capped `backlog` and
drained by the next poll; a poll also drops any stale SSE listener from the same session so
a dead socket can never swallow an event. The lobby shows which uplink is active —
`live stream · connected`, `long-poll uplink · live`, or `reconnecting…`.

> A dead stream used to log you out. It no longer does: transport failures now degrade to
> polling, and only an HTTP `401` clears the session.

If you later move to a custom server, `src/lib/relay.ts` is transport-agnostic — only
`attach/detach/emitTo` would change.

---

## 2. Getting started

```bash
npm install
# .env must contain DATABASE_URL (the template ships one for local Postgres)
npm run db:push        # npx drizzle-kit push  — creates verified_students + reports
npm run dev            # http://localhost:3000
```

Production:

```bash
npm run build
npm start
```

Health check: `GET /api/health`.

---

## 2b. Testing the chat

**Find a chat can never dead-end.** If nobody else is in the line, the queue falls back to
a scripted partner after `DEMO_FALLBACK_MS` (default 4000 ms) instead of spinning forever.
The fallback is cancelled the instant a real student arrives, so real matches always win.

Three ways to test:

| How | What to do |
| --- | --- |
| **Solo, zero clicks** | Press **Find a chat**. Alone, you land in a room with a demo partner after ~4s — typing indicator, replies, `delivered`/`read` ticks, Next / End / Report, the 500-char counter, icebreaker chips. All through the real engine and the real SSE stream. |
| **Solo, on demand** | **Practice with a demo partner** pairs immediately, without entering the queue. |
| **Two real clients** | Press **Open a 2nd window**. It opens `/auth?roll=…&auto=1`, which pre-fills and auto-submits a roll derived from your *own* session code but a **different faculty** — so it is always a valid, always-distinct second student. Press **Find a chat** in both windows. |
| **Two devices** | Same thing over the network — the SSE uplink is one long-lived `GET`. |

> **Gotcha:** authenticating with the *same* roll number in a second window reuses the
> existing session (that is what keeps a page refresh from orphaning a partner), so both
> windows become **one** user and can never match each other. The **Open a 2nd window**
> button sidesteps this by deriving a different faculty code for you.

The demo partner is never counted in `online`, `searching` or `chatting`, and it is
destroyed with its room. If the SSE uplink ever fails, the lobby shows a **Reconnect**
button instead of a silently disabled one.

### Environment variables

| Key | Required | Purpose |
| --- | --- | --- |
| `DATABASE_URL` | yes | Postgres connection string (Drizzle) |
| `AUTH_PEPPER` | recommended | Extra secret mixed into the roll-number SHA-256. Falls back to a dev default — **set it in production**. |

---

## 3. Module map

```
src/
├─ lib/
│  ├─ pstu.ts        ① Roll parser / validator (SSFFRRR), faculty 01–10, DVM↔AH ranges
│  ├─ relay.ts       ② Presence + FIFO matchmaking engine + ephemeral rooms
│  └─ useRelay.ts     Client session: SSE uplink, reducer, all actions
├─ app/api/
│  ├─ relay/route.ts        POST actions (auth, queue, message, typing, read, next, end, report)
│  ├─ relay/stream/route.ts GET  SSE uplink (one long-lived connection per student)
│  └─ presence/route.ts     GET  anonymous aggregate counters (usable pre-auth)
├─ components/
│  └─ Header.tsx      Wordmark, live online count, theme toggle
├─ app/
│  ├─ page.tsx        ① Intro — what the app is, one button
│  ├─ auth/page.tsx   ② Roll number + faculty only, with the live decode line
│  └─ chat/page.tsx   ③ Lobby → 1-on-1 chat box (queue, messages, composer)
└─ db/schema.ts       verified_students (roll hash only) + reports
```

### Pages

| Route | Purpose |
| --- | --- |
| `/` | Introduces the app: headline, one paragraph, one button. |
| `/auth` | **Step 1 — a single faculty drop-down.** Nothing else on the page. Continue routes to `/verify`. |
| `/verify` | **Step 2 — the roll gate.** The roll must match the selected faculty's `FF` code. Any failure returns **one flat message** — *"The roll number doesn't match the faculty code."* — with no decoding, no mismatch detail and no hints, so an outsider learns nothing. |
| `/chat` | Lobby with the online count and **Find a chat**, then the 1-on-1 chat box. Redirects to `/auth` when there is no verified session. |

---

## 4. Roll number rules (`src/lib/pstu.ts`)

Format `SSFFRRR`, 7 digits.

| FF | Faculty | Notes |
| --- | --- | --- |
| `01` | Agriculture | |
| `02` | Computer Science and Engineering | |
| `03` | Business Administration | |
| `04` | Animal Science and Veterinary Medicine | **Babuganj Campus** — shared prefix, split by RRR |
| `05` | Fisheries | |
| `06` | Environmental Science and Disaster Management | |
| `07` | Nutrition and Food Science | |
| `08` | Law and Land Administration | |
| `09` | Oceanography | sequential cohort code |
| `10` | Engineering | sequential cohort code |

**Session (`SS`)** — `≤79 → 2000+SS`, `≥80 → 1900+SS`. `20` → `2020–21`. Accepted range
is `1998` … current year; anything else returns a specific message.

**Faculty 04 track resolution** — configured in `FACULTY_04_PROGRAMMES`:

| Track | RRR band |
| --- | --- |
| DVM — Doctor of Veterinary Medicine | `001`–`175` |
| AH — B.Sc. in Animal Husbandry | `176`–`400` |

Edit that one array to re-band. A roll inside a band auto-resolves; a mismatched manual
selection is rejected with the exact numbers; a roll outside every band requires an
explicit track choice and returns a warning rather than locking the student out.

Every failure is a *specific* inline message — `Mismatch: roll 2002001 encodes faculty 02 —
Faculty of Computer Science and Engineering — but you selected 01 — Faculty of Agriculture…`
— never "invalid roll number".

### Hashing

`SHA-256( AUTH_PEPPER + "::" + roll )` is computed **server-side only**. The raw roll is
sent once over the auth exchange, validated, hashed, and never persisted or rendered in any
chat payload. Chat partners receive only `alias` + `anonId`, and faculty/session only if
**both** sides flip the "reveal" switch (default: off).

---

## 5. Matchmaking (`src/lib/relay.ts`)

* **FIFO** — clients are appended to `queue[]`. `drain()` scans for the earliest
  *compatible* pair `(i, j)` so a single strict-filtered student can never stall the line.
* **Filters** — `any` (default, fastest) / `faculty` / `session`. The stricter of the two
  sides' filters wins; `any` matches anything.
* **Repeat avoidance** — a pair that just talked is deprioritised for 45 s, with a
  fallback pass so a two-student queue still matches.
* **Blocklist** — reporting adds the partner's roll hash to a per-user block set and
  permanently excludes them from future pairing.
* **Presence** — `online` = open SSE connections, `searching` = queue length, `chatting` =
  active rooms. Broadcast on every state change; `GET /api/presence` for pre-auth polling.
* **Disconnect grace** — 8 s before a dropped uplink drops the user, so an EventSource
  auto-reconnect never tears down a live chat.

---

## 6. Keyboard & UX

| Key | Action |
| --- | --- |
| `Enter` | send message |
| `Shift + Enter` | newline |
| `Esc` | next partner (closes the report drawer first) |
| — | 500-char cap with live counter, jump-to-latest pill, delivered/read ticks, typing indicator |

States: `Authenticating → Lobby/Waiting → In Chat → Partner disconnected`, each with its
own motion, lamp colour and system line. Dark is the default; the daylight panel is one
click away in the rail and persists to `localStorage`.

---

## 7. Privacy contract

1. Roll numbers are stored **only** as salted SHA-256 digests.
2. No message, alias, room or transcript is ever written to disk — rooms are deleted from
   memory on `next` / `end` / `report` / `leave`, and the message ring buffer is cleared
   with them.
3. No avatars, display names, bios or follower graphs exist in the schema.
4. Abuse reports reference hashes, never identities.

# Find me in PSTU

Real-time, **anonymous** 1-on-1 chat. No roll number, faculty selection, or account is required.

> **Renaming:** the product name lives in one file — `src/lib/brand.ts`. Change
> `BRAND_NAME` / `BRAND_HIGHLIGHT` there and the browser tab, header lockup, intro
> headline and empty-state splash all follow.

No profiles. No avatars. No persistent chat history. Optional public notes are visible only
while their author is online. Rooms are destroyed the moment a conversation ends.

The demo partner uses local saved replies selected by matching common words and questions.
Demo messages are not sent to an external AI provider.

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
| Chat state disappears or a guest session restarts | A scale-out event moves the next request to a different instance, which has never heard of that session or `roomId`. The client starts a fresh anonymous session automatically. |
| Demo partner appears then disappears | Same instance hop — the room only exists on the instance that created it. |

To be precise about what is *not* the problem: Vercel **does** support streaming responses
and SSE, and a single 20 s long-poll is well inside its execution limits. Transport is not
the issue. **Shared mutable state is.** No amount of `maxDuration` or `vercel.json` tuning
fixes it.

There is also a reason not to "fix" it by moving state to a database: this app's central
promise is that **no user or chat data is persisted**. The app has no database connection: guest sessions, queues, blocklists, rooms and messages
exist only in process memory. Rooms and pending message events are cleared as soon as either
participant leaves.

### So where should it run?

Anywhere that keeps **one long-lived Node process** alive. Zero code changes required —
a `Dockerfile` is included.

| Host | How |
| --- | --- |
| **Railway** | New Project → Deploy from GitHub. Railway detects the `Dockerfile`. |
| **Render** | New → Web Service → Docker. |
| **Fly.io** | `fly launch` → `fly deploy`. |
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

| Key | Where to set | Purpose |
| --- | --- | --- |
| `NEXT_OUTPUT` | Docker build | Set to `standalone` by the Dockerfile. Leave unset otherwise. |
| `RELAY_UPSTREAM_URL` | Vercel frontend | Origin of the single relay service, e.g. `https://pstu-relay.example.com` (no path). |
| `RELAY_UPSTREAM_SECRET` | Vercel frontend | Shared secret sent only from Vercel's server routes to the relay service. |
| `RELAY_SERVICE_SECRET` | Relay service, when proxied | Must match `RELAY_UPSTREAM_SECRET`; rejects direct relay API requests. |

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
- **Region.** Keep the app close to its users for lower latency.

### If you genuinely must use Vercel

Keep the frontend on Vercel and run the relay on one always-on Node service:

1. Deploy this repository to Railway, Render, Fly.io, or another single-instance Docker host.
   The included `Dockerfile` runs the relay and web app together. Configure exactly one
   instance and set `RELAY_SERVICE_SECRET` to a long random value.
2. In Vercel project settings, set `RELAY_UPSTREAM_URL` to that service's HTTPS origin
   (origin only, without `/api` or a trailing path) and set `RELAY_UPSTREAM_SECRET` to the
   same random value.
3. Redeploy the Vercel frontend. Its `/api/relay`, SSE stream, and `/api/presence` handlers
   now proxy to the single relay process. The relay rejects API and stream requests that do
   not carry the shared secret.

Do not set `RELAY_UPSTREAM_URL` on the relay service itself. If either Vercel variable is
missing or invalid, the proxy responds with an explicit configuration error rather than
silently starting an isolated relay. No database or chat-history storage is introduced:
presence, queues, and active room messages stay in that one process's memory and are lost
when the relay restarts. A relay restart ends active sessions, but normal Vercel function
instance changes no longer create new sessions or split online counts.

---

## 1. Stack

| Layer | Choice |
| --- | --- |
| Framework | Next.js 16 (App Router, Route Handlers, RSC where useful) |
| Real-time | **Server-Sent Events** uplink + `POST` actions (no extra server process, no WS dependency) |
| State engine | In-process singleton (`src/lib/relay.ts`) on one relay host; Vercel API routes proxy to that host |
| Persistence | None — user and chat state is volatile process memory |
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

**Demo chats are optional.** If nobody else is in the line after five seconds, a popup offers
the scripted demo partner or the choice to keep waiting. Choosing the demo keeps the real
matchmaking queue active, so a real participant replaces the demo as soon as a match is ready.

Three ways to test:

| How | What to do |
| --- | --- |
| **Solo, waiting** | Press **Find a chat**, accept the respect pledge, and continue. After five seconds, choose **Try Demo** or **Keep Waiting**. The demo has saved keyword replies, typing indicator, `delivered`/`read` ticks, Skip / End / Block, the 500-char counter, and icebreaker chips. |
| **Solo, on demand** | Choose **Demo partner** in the chat list to open one immediately. |
| **Two real clients** | Use two separate devices or browsers, then press **Find a chat** in both. No account or roll number is required. |

The demo partner is not a real participant or an AI model. It selects from prepared answers by
matching common words and question patterns, so replies are limited to site help and a few
general conversation topics. Unknown questions receive a prompt to try a supported topic.
Messages exist only in the active in-memory room and are cleared when the chat ends.

The demo partner is never counted in `online`, `searching` or `chatting`, and it is
destroyed with its room. If the SSE uplink ever fails, the lobby shows a **Reconnect**
button instead of a silently disabled one.

Online users may share an optional short note. The lobby's notes queue lists only users
with a non-empty note; the header's online badge remains the total live count. Tapping an
available note-sharer sends an invite; they must accept before a private chat opens.
Notes and invites expire with the in-memory session and are never saved.

The respect pledge is required before matchmaking or starting an invite/demo conversation.
Its acceptance is scoped to the current anonymous token in `sessionStorage`; it does not
store message content. Notes and chat messages are checked in the browser and again by the
relay. Edit the starter word list and normalization rules in `src/lib/profanityFilter.ts`.

---

## 3. Module map

```
src/
├─ lib/
│  ├─ relay.ts       Presence, invites, FIFO matchmaking + ephemeral rooms
│  ├─ useRelay.ts     Client session: SSE uplink, reducer, all actions
│  └─ profanityFilter.ts Editable moderation terms and normalization
├─ app/api/
│  ├─ relay/route.ts        POST actions (guest, pledge, note, invite, queue, message, next, end, block)
│  ├─ relay/stream/route.ts GET  SSE uplink (one long-lived connection per guest)
│  └─ presence/route.ts     GET  anonymous aggregate counters
├─ components/
│  └─ Header.tsx      Wordmark, live online count, theme toggle
├─ app/
│  ├─ page.tsx        ① Intro — what the app is, one button
│  ├─ auth/page.tsx   Legacy route → /chat
│  ├─ verify/page.tsx Legacy route → /chat
│  └─ chat/page.tsx   Lobby → 1-on-1 chat box (notes, pledge, queue, composer)
```

### Pages

| Route | Purpose |
| --- | --- |
| `/` | Introduces the app: headline, one paragraph, one button. |
| `/auth`, `/verify` | Legacy URLs redirect directly to `/chat`; neither collects credentials. |
| `/chat` | Starts a temporary anonymous guest session, then opens the lobby and 1-on-1 chat. |

---

## 4. Anonymous sessions

Opening `/chat` creates a random guest identity. No roll number, faculty, or student
eligibility is checked; this is anonymous chat, not institutional authentication. Only the
temporary alias and session token are kept in browser `sessionStorage` to recover a
same-process session after navigation or refresh.

The relay's user map is process-local, while `sessionStorage` only preserves the browser
token. A reload that outlasts the relay's 60-second disconnect grace period, a process restart,
or a request routed to another server instance can invalidate that token. Previously, a 401
cleared the token and sent users back through roll verification; now the chat starts a fresh
anonymous session automatically. An active room can still be lost when its process disappears.

---

## 5. Matchmaking (`src/lib/relay.ts`)

* **FIFO** — clients are appended to `queue[]`; `drain()` pairs the earliest available
  participants.
* **Repeat avoidance** — a pair that just talked is deprioritised for 45 s, with a
  fallback pass so a two-student queue still matches.
* **Blocklist** — blocking adds the partner's temporary session id to an in-memory set and
  excludes them from future pairing during that session.
* **Presence** — `online` = active guest sessions, `searching` = people in the queue, and
  `chatting` = real people in active rooms. Counts and the online directory update live.
* **Public notes** — optional 160-character notes live only in relay memory. The lobby list
  includes only non-empty notes; clearing a note or disconnecting removes it from the list.
  Online users can invite available users; the owner must accept, and an invite expires after
  30 seconds.
* **Respect pledge and moderation** — starting a conversation requires a checked pledge once
  per anonymous session. A configurable profanity filter runs in the UI and relay before notes
  or messages can be broadcast.
* **Disconnect grace** — a dropped uplink gets 60 seconds to reconnect before its user and
  room are removed. SSE streams can run up to five minutes before the browser reconnects.

---

## 6. Keyboard & UX

| Key | Action |
| --- | --- |
| `Enter` | send message |
| `Shift + Enter` | newline |
| `Esc` | next partner (closes the block panel first) |
| — | 500-char cap with live counter, jump-to-latest pill, delivered/read ticks, typing indicator |

States: `Starting session → Lobby/Waiting → In Chat → Partner disconnected`, each with its
own motion, lamp colour and system line. The disconnected chat stays visible until Home or
Next Chat is chosen. Dark is the default; the daylight panel is one click away in the rail and
persists to `localStorage`.

---

## 7. Privacy contract

1. The app has **no database** and performs no server-side persistent writes for user,
   identity, report, room or message data.
2. No roll number or faculty details are collected. Guest identities and public notes live
   only in active process memory.
3. Chat messages live only in the active room and clients' memory. When either participant
   ends, skips, blocks or leaves, the room and pending message events are cleared. The other
   participant can keep the visible transcript until choosing Home or Next Chat; it is not
   saved or restored after a page reload.
4. Session tokens and display aliases are kept in browser `sessionStorage` for refresh
   recovery and removed when the user ends the session. The pledge marker is scoped to that
   token. No chat messages are stored there.

Earlier versions could write hashed roll numbers and abuse reports to a configured
PostgreSQL database. This version no longer connects to a database and does not erase
records created by earlier versions; remove any old database separately if it was used.

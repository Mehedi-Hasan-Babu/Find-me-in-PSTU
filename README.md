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

Yes. The relay uses Upstash Redis as a shared, short-lived state store, so separate Vercel
function instances see the same guest sessions, presence, notes, matchmaking queue, invites,
rooms, and event backlog. No single long-lived relay process is required.

The app does not keep a chat-history database. Active relay state is stored in Redis with a
120-second TTL, refreshed by active clients. Disconnected sessions are removed after the
heartbeat grace period, and room messages are deleted as soon as a participant ends, skips,
or leaves the chat.

### So where should it run?

The included `Dockerfile` can also be deployed to Railway, Render, Fly.io, Cloud Run, or a
VPS. Those hosts use the same Upstash configuration.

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
| `UPSTASH_REDIS_REST_URL` | Vercel or app host | Upstash Redis REST endpoint. |
| `UPSTASH_REDIS_REST_TOKEN` | Vercel or app host | Token for the Upstash Redis database. |
| `KV_REST_API_URL` | Vercel Upstash integration | Alternative Upstash Redis REST endpoint. |
| `KV_REST_API_TOKEN` | Vercel Upstash integration | Alternative token for the Upstash Redis database. |

### Notes for the host you pick

- **Shared Redis.** Set either the `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN`
  pair or the `KV_REST_API_URL` / `KV_REST_API_TOKEN` pair in every environment that runs
  the app. Without either complete pair, the API returns an explicit configuration error
  rather than falling back to process-local state.
- **Streaming.** SSE needs the proxy in front of the app to not buffer responses. On a VPS,
  disable response buffering for the stream route (`proxy_buffering off;` in nginx) — the
  route sends `X-Accel-Buffering: no`.
- **Ephemeral data.** Redis contains only active sessions and relay state; the shared state
  key expires after 120 seconds without activity. Messages are removed immediately on room
  teardown and are never copied to a chat-history store.
- **Region.** Keep the app close to its users for lower latency.

### Vercel setup

1. Create an Upstash Redis database or connect the Upstash integration to the Vercel project.
2. Ensure either the `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN` pair or the
   `KV_REST_API_URL` / `KV_REST_API_TOKEN` pair is available in the Vercel project environment.
3. Redeploy. The relay actions, SSE stream, and presence endpoint now share state through Redis.

The same configuration is required for local development and other deployment hosts. Never
commit the Upstash token to the repository.

---

## 1. Stack

| Layer | Choice |
| --- | --- |
| Framework | Next.js 16 (App Router, Route Handlers, RSC where useful) |
| Real-time | **Server-Sent Events** uplink + `POST` actions (no extra server process, no WS dependency) |
| State engine | Upstash Redis shared by all Next.js route-handler instances |
| Persistence | Ephemeral relay snapshot with a 120-second TTL; rooms/messages are deleted on leave |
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
| Request | one long-lived `GET /api/relay/stream` | looping `POST /api/relay {type:"poll"}` |
| Server | reads the shared Redis event backlog every 2.5 s | returns queued Redis events; the client retries after a short delay |

Both feed the same `handleEvent()` switch in `src/lib/useRelay.ts`, so behaviour is
identical. Events are held in a capped, short-lived Redis backlog until the client drains
them, so a different function instance can deliver events without relying on process memory.
The lobby shows which uplink is active —
`live stream · connected`, `long-poll uplink · live`, or `reconnecting…`.

> A dead stream used to log you out. It no longer does: transport failures now degrade to
> polling, and only an HTTP `401` clears the session.

All route instances share the same Redis-backed relay state.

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
Messages exist only in the active Redis-backed room and are cleared when the chat ends.

The demo partner is never counted in `online`, `searching` or `chatting`, and it is
destroyed with its room. If the SSE uplink ever fails, the lobby shows a **Reconnect**
button instead of a silently disabled one.

Online users may share an optional short note. The lobby's notes queue lists only users
with a non-empty note; the header's online badge remains the total live count. Tapping an
available note-sharer sends an invite; they must accept before a private chat opens.
Notes and invites expire with the temporary Redis session and are never saved as history.

The respect pledge is required before matchmaking or starting an invite/demo conversation.
Its acceptance is scoped to the current anonymous token in `sessionStorage`; it does not
store message content. Notes and chat messages are checked in the browser and again by the
relay. Edit the starter word list and normalization rules in `src/lib/profanityFilter.ts`.

---

## 3. Module map

```
src/
├─ lib/
│  ├─ relay.ts       Upstash-backed presence, invites, FIFO matchmaking + ephemeral rooms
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
eligibility is checked; this is anonymous chat, not institutional authentication. The
temporary alias and session token are kept in browser `sessionStorage`; active session state
is shared through Upstash Redis so refreshes and function-instance changes can recover it.
Inactive sessions expire after the disconnect grace period, and the shared state key has a
120-second TTL.

---

## 5. Matchmaking (`src/lib/relay.ts`)

* **FIFO** — clients are appended to `queue[]`; `drain()` pairs the earliest available
  participants.
* **Repeat avoidance** — a pair that just talked is deprioritised for 45 s, with a
  fallback pass so a two-student queue still matches.
* **Blocklist** — blocking adds the partner's temporary session id to an ephemeral set and
  excludes them from future pairing during that session.
* **Presence** — `online` = active guest sessions, `searching` = people in the queue, and
  `chatting` = real people in active rooms. Counts and the online directory update live.
* **Public notes** — optional 160-character notes live only in the temporary relay state. The lobby list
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

1. The app has **no durable database or chat-history store**. Upstash Redis temporarily holds
   active relay state with a 120-second TTL so Vercel instances can coordinate.
2. No roll number or faculty details are collected. Guest identities and public notes exist
   only in active Redis state and expire after inactivity.
3. Chat messages live only in the active room and clients' memory. When either participant
   ends, skips, blocks or leaves, the Redis room and pending message events are deleted. The
   other participant can keep the visible transcript until choosing Home or Next Chat; it is
   not restored after the room has ended.
4. Session tokens and display aliases are kept in browser `sessionStorage` for refresh
   recovery and removed when the user ends the session. The pledge marker is scoped to that
   token. No chat messages are stored there.

Earlier versions could write hashed roll numbers and abuse reports to a configured
PostgreSQL database. This version no longer connects to a database and does not erase
records created by earlier versions; remove any old database separately if it was used.

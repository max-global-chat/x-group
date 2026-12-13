# X Group — own server API (PHP + MySQL)

The app's own backend, on the user's Hostinger shared hosting
(PHP 8.3 + MySQL, no persistent processes). It is an **additional
transport** for the chat app — not a replacement for Nostr, MQTT
or Blossom. The app stays on GitHub Pages at
`https://x-group.is-a.dev` (**the domain is final** — owner
decision 12 Dec 2026; never change it); the API lives at
`https://spry-lightseagreen-eel-67.hostingersite.com/api` and the
app reads that URL from `transports.json` (the `api` field), so
the API address can change later without an app redeploy.

Hardening round 12 Dec 2026 (audit #5/#6/#7/#8/#14): signature
verification on publish, oldest-first backfill pagination,
signed group-preview writes, generic push payloads with a
single server VAPID identity, per-recipient view-once,
SSRF-guarded link unfurl, per-endpoint rate limits.
Directory round 12 Dec 2026: signed user directory
(code -> pubkey/name/country for add-by-code) and the removed
default group's preview handling in `go.php`.
Usernames round 13 Dec 2026: unique @usernames bound to a
device pubkey (signed-proof claim/change/release, 7-day hold
on released names).

## What it is for

1. **A store that re-delivers.** The app posts the same signed
   kind-1 event it would publish to a relay; the server verifies
   the signature, stores the envelope, and any member can poll
   it later. A message sent while you were offline is there
   when you come back — even if every relay dropped it.
2. **Real enforcement, for server-routed messages.** The
   5,000-member cap, admin delete-for-everyone, disappearing
   messages and view-once are enforced here by the server
   instead of trusted to every client.
3. **Accounts that work across devices.** An opt-in server
   account (username + password) links a device identity to a
   username. Joining, reading and publishing stay login-free.
   (Honest: an account restores nothing by itself — identity
   export is what moves an ID between devices.)
4. **Closed-app push from our server.** One server VAPID
   keypair; generic payloads (group name + "New message", never
   a plaintext preview); sent by the every-minute cron.
5. **Per-group share previews** (`go.php` + group_meta) and
   **privacy-first link previews** (`POST /api/unfurl`).
6. **A user directory for add-by-code.** A member publishes a
   signed row binding their 4-char code to their pubkey, name
   and country; anyone can resolve a code back to that
   identity to start a 1-to-1 chat.
7. **Unique usernames.** A member claims one @name (3-20
   chars) bound to their pubkey with a signed proof; anyone
   can check availability or resolve a name back to that
   identity (plus its directory code/display name).

## What it is NOT

- Not realtime. Shared hosting cannot run a persistent
  WebSocket relay. The server leg is HTTPS polling — a
  reliability layer, not a realtime replacement for wss at
  5,000-member scale.
- Not a replacement for the free stack. If the API is down,
  the app works as before (Nostr/MQTT/Blossom) and the server
  leg fails silent.
- Not a decryptor. The server never sees keys and never
  decrypts: a v2 envelope stays ciphertext here exactly as on
  a relay. Plaintext (v1) messages are visible to the server,
  like any relay.
- Not total enforcement. Cap/admin/disappearing/view-once are
  enforced ONLY for server-routed messages; Nostr/MQTT remain
  honest-users. The server admin list is its own and can drift
  from the app's in-meta admin list. Sybil identities are
  cheap — signature verification stops forgery, not fake
  members.

## Deploy (hosting panel only — no shell)

### First install

1. Site + SSL in `public_html` (already done).
2. hPanel > Databases > MySQL: create database + user.
3. phpMyAdmin > Import `schema.sql`, then `schema-groups.sql`,
   then `schema-codes.sql` (counter; seed per "The code
   counter" below), then `schema-unfurl.sql`, then
   `schema-directory.sql`, then `schema-usernames.sql`.
   (Fresh `schema.sql`/`schema-groups.sql` already contain the
   hardening shape — do NOT also import `schema-hardening.sql`
   on a fresh install.)
4. File Manager > `public_html/api/`: upload `api.php`,
   `lib.php`, `webpush.php`, `schnorr.php`, `unfurl.php`,
   `.htaccess`. Upload `go.php` to `public_html/` (site root).
5. Create `public_html/api/config.php` from
   `config.php.example` (DB credentials, long random
   `cron_secret`, VAPID keys, optional `site_base`).
   `config.php` is NEVER committed and never overwritten by an
   upload from the repo.
6. VAPID: run `gen-vapid.php` once (one-off cron), paste keys
   into `config.php`, DELETE `gen-vapid.php` from the server.
7. Cron every minute:
   `curl -s -X POST -H "X-Cron-Secret: <secret>" https://spry-lightseagreen-eel-67.hostingersite.com/api/cron/run`
8. `public_html/thumbs/` — link-preview thumbnails live here.
   `unfurl.php` creates it (with a script-blocking `.htaccess`)
   if the web server may write to `public_html/`; if not,
   create it in File Manager and make it writable.
9. PHP extensions (hPanel > PHP Configuration): **GMP or
   bcmath** (signature verification — GMP preferred), **GD**
   (logo/thumbnail re-encoding), **cURL** (push + unfurl),
   **DOM/libxml** (unfurl parsing), **mbstring**, **openssl**.
10. Verify: `GET /api/health` →
    `{"ok":true,"version":1,"sigVerify":true,"unfurl":true,"gd":true,"usernames":true,...}`.
    Any `false` names the missing extension/module.
    `GET /api/vapid` shows the push public key when configured.

### Hardening update on the live server (12 Dec 2026 round)

The code feature-detects the new schema, so order is flexible;
this order is cleanest:

1. phpMyAdmin > Import `schema-hardening.sql` (run once; a
   re-import errors on duplicate column/keys — harmless).
2. phpMyAdmin > Import `schema-unfurl.sql` (idempotent).
3. Upload to `public_html/api/`: `api.php`, `lib.php`,
   `webpush.php`, `schnorr.php`, `unfurl.php`, `.htaccess`.
   Upload `go.php` to `public_html/`. **Do not touch
   `config.php`.**
4. Confirm `public_html/thumbs/` exists/writable (or let
   unfurl create it); optionally add `'site_base'` to
   `config.php` (see `config.php.example`).
5. Enable GMP/bcmath + GD + cURL + DOM in hPanel if health
   flags say they are missing.
6. Verify `/api/health` flags all true; publish/poll a test
   message in a throwaway group; check a group invite preview
   (`go.php?g=<room>`); `POST /api/unfurl` a public URL;
   confirm the cron answers `{"ok":true,...}` (a second
   overlapping run answers `"skipped":"locked"`).

### Directory + removed-group update (12 Dec 2026)

Order is flexible — `api.php` feature-detects the directory
table (before the import, directory GET answers 404 and
POST/DELETE answer 503; nothing else is affected). Cleanest
order:

1. phpMyAdmin > Import `schema-directory.sql` (idempotent).
2. Upload `api.php` to `public_html/api/` and `go.php` to
   `public_html/` (site root). **Do not touch `config.php`**
   or any other file.
3. Verify: `GET /api/directory?code=ZZZZ` (an unclaimed code)
   answers `404 {"ok":false,"error":"not_found",...}`; in the
   app, publish your directory entry and look your own code
   up; open `go.php?g=max-global-chat-v1` and confirm the
   preview names only "X Group" (no group image) and lands on
   `https://x-group.is-a.dev/#g=max-global-chat-v1`, where
   the app shows its removed-group screen; check a normal
   group's `go.php?g=<room>` preview is unchanged.

### Usernames update (13 Dec 2026)

Order is flexible — `api.php` feature-detects the usernames
table (before the import, every `/usernames/*` endpoint
answers `503 usernames_unavailable` and `/health` reports
`usernames:false`; nothing else is affected). Cleanest order:

1. phpMyAdmin > Import `schema-usernames.sql` (idempotent).
2. Upload `api.php` to `public_html/api/`. **Do not touch
   `config.php`** or any other file.
3. Verify: `GET /api/health` shows `"usernames":true`;
   `GET /api/usernames/check?u=admin` answers
   `{"ok":true,"username":"admin","available":false,"reason":"reserved"}`;
   `GET /api/usernames/check?u=some.free.name` answers
   `available:true, reason:null` (until somebody claims it);
   in the app, claim a username, confirm a second device
   sees it as `taken`, change it and confirm the old name
   checks as `held`, and look the new name up.

### Security update (track B, 13 Dec 2026)

Order is flexible — `message_tombstones` is feature-detected
(before its import, delete-for-everyone behaves as before).
Cleanest order:

1. phpMyAdmin > Import `schema-security.sql` (idempotent).
2. Upload `api.php`, `lib.php`, `unfurl.php`, `webpush.php`,
   `.htaccess` to `public_html/api/` and `go.php` to
   `public_html/`. **Do not touch `config.php`.** (If
   `gen-vapid.php` is still on the server, delete it; the new
   copy is CLI-only as a second layer.)
3. Verify: `GET /api/health` ok with `sigVerify:true`;
   send a message (server leg confirms); delete a message
   for everyone and confirm it stays gone; claim/check a
   username; unfurl a link.

What changed: publish signature verification fails **closed**
(503 when schnorr.php/GMP/bcmath is missing — the client
falls back to the relay transports); already-expired
envelopes are refused (no store, no push); admin-deleted
messages are tombstoned against envelope replay (410);
creator-admin is seeded only by a room's first-ever server
message and the last admin cannot be removed; rate limits
are one atomic upsert (parallel bursts cannot race past
them) and IPv6 is limited per /64; CORS trusts only
`https://x-group.is-a.dev` (the retired global-chat
subdomain was dropped); account tokens are no longer
accepted in a URL; login timing no longer reveals whether
an account exists and guessing is bounded per account;
unfurl refuses this API site / `*.hostingersite.com`,
https→http downgrades and more credential query keys, and
never persists a URL query string; errors never leak
internals. No client change is required; an old client
against this server keeps working (username proofs already
carried the now-required `c=username` tag and fresh
`created_at`).

## Endpoints

| Method | Path | What it does |
|---|---|---|
| GET | /api/health | `{ok, version, time, sigVerify, unfurl, gd, usernames}` capability flags |
| GET | /api/vapid | Server Web Push public key (or null) |
| POST | /api/codes | Next code sequence → `{ok, seq}`. 409 `exhausted`; 10/min/IP |
| POST | /api/messages | Publish signed envelope (contract below) |
| GET | /api/messages | Poll/backfill (contract below) |
| DELETE | /api/messages | Admin-only delete-for-everyone `{token, room, messageId}` |
| POST | /api/rooms/admins | Admin add/remove `{token, room, username, action}` |
| POST | /api/auth/register | Optional account → `{token, username}` |
| POST | /api/auth/login | Same shape; wrong password 401 |
| GET | /api/auth/me | Who is this token |
| POST | /api/push/subscribe | Register ONE device subscription for all rooms `{v:2, endpoint, keys, rooms[], pub?, deviceId?, oldEndpoint?, token?}` (legacy `{room}` still works) |
| POST | /api/push/unsubscribe | Delete every row for `{endpoint}` |
| POST | /api/groups/meta | Publish group name/logo — signed proof required (below) |
| GET | /api/groups/meta?room | Read group name/logo (public). 404 when unpublished |
| GET | /api/groups/logo?room | Logo image bytes (magic-checked, nosniff) |
| POST | /api/unfurl | Link preview `{url}` → `{ok,title,description,image}` or `{ok:false}` |
| POST | /api/directory | Publish code → identity, signed proof required (below) |
| GET | /api/directory?code=XXXX | Resolve a code → `{ok,code,pubkey,name,country}` or 404 |
| DELETE | /api/directory | Remove own entry `{proof}`; idempotent |
| GET | /api/usernames/check?u=NAME | Availability → `{ok,username,available,reason}` (below) |
| POST | /api/usernames/check | Batch availability `{usernames:[<=20]}` → `{ok,results}` |
| POST | /api/usernames/claim | Claim a name `{username, proof}` — signed proof required |
| POST | /api/usernames/change | Change name `{username:<new>, proof}`; old name held 7 days |
| POST | /api/usernames/release | Release own name `{username, proof}`; held 7 days |
| GET | /api/usernames/lookup?u=NAME | Resolve → `{ok,username,pubkey,code,name}` or 404 |
| GET | /api/usernames/mine?pubkey=HEX | The pubkey's active name → `{ok,username}` (null if none) |
| POST | /api/cron/run | Cron only (secret): cleanup + push |

Room ids are exact formats only: `max-global-chat-v1`,
`gc-` + 10 lowercase base-36 chars, or DM rooms
`dm-<24hex>-<24hex>`. Anything else is a 400 everywhere.

### Publish contract — POST /api/messages

Body: `{room, event, preview?, viewOnce?, deviceId?, token?}`
where `event` is the signed Nostr kind-1 envelope.

- The event id is recomputed and the BIP340 Schnorr signature
  verified (`schnorr.php`; needs GMP or bcmath). Forged or
  tampered events are 400 `bad_signature`. Only if no bigint
  extension exists at all does publish degrade to shape-only
  (logged; `/health` shows `sigVerify:false`) — enable the
  extension rather than accepting that.
- `room` must equal the event's signed `g` tag, and a v2
  envelope's `room`/`from` must agree with the event. No
  cross-room replay.
- `preview` is ignored and never stored. `viewOnce` in the
  body is ignored: view-once is derived from the SIGNED v1
  content only (E2EE view-once cannot be seen by the server
  and stays governed by the app's own rules).
- Size caps: event ≤100 KB encoded (the app sends ≤65,536),
  `created_at` within 35 days back / 10 minutes forward.
- Duplicate publish of the same event is idempotent:
  `200 {ok, id, duplicate:true}`, no second push job. A
  different event reusing a message id is
  `409 message_id_conflict`.
- New sender in a room with 5,000 distinct senders:
  `403 room_full` ("This group is full"). Existing members
  are never locked out.
- Success: `201 {ok:true, id, storedAt}`.
- Rate limits (per-endpoint keys): 240/min/IP, 120/min/pubkey,
  3,000/min/room.

### Poll / backfill contract — GET /api/messages

Cursors are server row ids; pages are ≤100 rows, oldest-first
on the wire; expired rows are never returned.

- Forward: `?room=R&since=<rowId>&limit=100&pub=<myPubkey>`
  returns rows `id > since` ascending. **`since=0` is the
  OLDEST page** (the backfill fix — it used to return the
  newest page, permanently skipping older history for new
  members). Response: `{ok, messages, next, prev, hasMore,
  hasMoreBefore}`; feed `next` back as `since`.
- Backward: `?room=R&before=<rowId>&limit=100` returns the
  page immediately older than `before` (`id < before`),
  ascending. Feed `prev` back as `before`; `hasMoreBefore`
  says whether older rows remain. Legacy form:
  `before >= 1000000000` is read as a unix-seconds
  `event_created_at` cursor (pre-hardening clients).
- View-once rows are delivered **per recipient**: each
  `pub` receives a view-once envelope at most once
  (`view_once_deliveries`), and the row survives for other
  recipients until expiry. A poll with no valid `pub`, or
  from the sender, never consumes one. Before
  `schema-hardening.sql` is imported, legacy
  deliver-once-then-delete applies.
- Rate limits: 180/min per IP+room, 900/min per IP.
- Honest limit: polling is unauthenticated (the deployed
  client sends no signed read proof, and requiring one would
  break it). Knowing a room id lets anyone fetch its
  envelopes — E2EE ciphertext for v2, readable for v1, same
  as a relay. Rate limits bound scraping; they are not
  access control. `pub` is a claimed identity, so view-once
  consumption is best-effort against pubkey rotation.

### Group preview contract — POST /api/groups/meta

Body: `{room, name, logo, proof}`. `logo` is a data-URL
jpeg/png/gif/webp (≤200 KB) or `""` to clear; it is
magic-byte checked and re-encoded (max 1200 px, metadata
stripped) when GD is available. DM rooms are refused.

`proof` is a signed Nostr kind-1 event binding the write:

```json
{
  "kind": 1,
  "created_at": "<unix seconds, within 5 min of server>",
  "tags": [["g", "<room>"], ["c", "groupmeta"]],
  "content": "{\"type\":\"group-meta\",\"room\":\"<room>\",\"name\":\"<name>\",\"logoHash\":\"<sha256 hex of the exact logo string sent>\"}",
  "pubkey": "...", "id": "...", "sig": "..."
}
```

`name` in the proof is the trimmed name as sent. The server
verifies id + signature (fails closed with 503 if it cannot
verify at all) and requires the signer to be a known member
where determinable: they have published a server-routed
message in the room, or are the recorded previous publisher.
Bootstrap: a room with no server messages and no recorded
publisher may be claimed by its first signed writer. A member
who has only used relay transports may need one
server-routed message first. Rate limits: 30/min/IP,
10/min/room, 30/min/signer. GET meta/logo stay public
(rate-limited 300/min/IP); the logo endpoint serves
magic-checked bytes with `nosniff` + sandbox CSP.

`go.php?g=<room>[&exp=<ms>]` serves per-group og tags
(group image full-bleed, name, link — no app logo) and
redirects to `https://x-group.is-a.dev/#g=<room>`.
The logo URL is built from config `site_base` or a validated
`*.hostingersite.com` host, never a raw Host header; DM
rooms redirect home; responses carry nosniff/CSP/referrer
headers and no inline script.

**Removed default group:** `go.php?g=max-global-chat-v1`
(group X, removed 12 Dec 2026) no longer previews as a live
group — it serves og tags naming only the app ("X Group",
no group image) and redirects to
`https://x-group.is-a.dev/#g=max-global-chat-v1`. The
hash form is deliberate (not the bare app root): the app
shows its "this group was removed" screen for that room
instead of silently landing the visitor on the home list.
All other groups preview exactly as before.

### Directory contract — /api/directory

Add-by-code: a member publishes their own code → identity
binding; anyone can resolve a code to start a 1-to-1 chat.

`POST /api/directory` body: `{code, pubkey, name, country,
proof}`. Validation: `code` exactly `/^[0-9A-Z]{4}$/`,
`pubkey` 64 lowercase hex, `name` a string sanitised
(control characters stripped, trimmed) to ≤30 characters,
`country` 2 letters (stored uppercase) or `""`.

`proof` is a signed Nostr kind-1 event binding the write,
on the group-meta model:

```json
{
  "kind": 1,
  "created_at": "<unix seconds, within 5 min of server>",
  "tags": [["c", "directory"]],
  "content": "{\"type\":\"directory\",\"code\":\"<code>\",\"pubkey\":\"<pubkey>\",\"name\":\"<name as sent>\"}",
  "pubkey": "...", "id": "...", "sig": "..."
}
```

The signer pubkey must equal the `pubkey` field (and the
content's), so nobody can publish, move or delete another
identity's row. The server verifies id + signature and
fails closed with 503 `proof_unverifiable` if it cannot
verify at all; a bad/stale/unbound proof is 403
(`proof_required` / `bad_proof` / `stale_proof`). The signed
name may be the name as sent or its sanitised form; the
stored value is always the sanitised one. `country` is the
one unsigned field in contract v1 — only the key holder can
write their own row, so the worst case is a proof replay
inside its 5-minute window restoring that same key's
previous code/name/country. (A client that also puts
`country` in the signed content gets it checked.)

Upsert: one row per code, one code per pubkey. Re-publishing
the same code+pubkey updates name/country. A code owned by a
**different** pubkey is `409 code_taken` — never taken over.
A pubkey publishing under a **new** code moves its row (the
old code stops resolving). Success:
`200 {ok:true, code, pubkey, name, country}`.

`GET /api/directory?code=XXXX` (exact uppercase; the client
uppercases what was typed) → `200 {ok:true, code, pubkey,
name, country}` — **only** those fields, never `updated_at`
or anything else — or `404 {ok:false, error:"not_found"}`.
A malformed code is the same 404 as an unknown one.

`DELETE /api/directory` body `{proof}` with the same signed
proof format; deletes the **signer's** row. Idempotent:
deleting an identity with no row is still
`200 {ok:true, deleted:0}`.

Rate limits (per-endpoint keys): writes (POST + DELETE
share one budget) 10/min/IP, lookups 60/min/IP. Before
`schema-directory.sql` is imported the endpoint degrades:
GET 404, POST/DELETE 503 `directory_unavailable` — deploy
order is flexible. Honest limit: the directory is a public
lookup by design — anyone who knows (or guesses; the
namespace is 36^4) a code can resolve it, bounded by the
lookup rate limit. Name/country are self-asserted by the
key holder; the binding that matters, code → pubkey, is
signature-proven and cannot be claimed by another key.

### Usernames contract — /api/usernames/*

One unique @name per device pubkey. Rules: 3-20 characters,
lowercase `a-z 0-9 . _` only, no leading/trailing dot, no
consecutive dots, at least one letter or digit. Input is
normalised (trim + lowercase) before every check, so `Alice`
and `alice` are the same name and only the lowercase form is
stored. Reserved names are refused: the list in
`xg_username_reserved_list()` (brand/official roles —
`admin`, `administrator`, `xgroup`, `support`, `official`,
`staff`, `moderator`, `security`, `abuse`, `owner`,
`founder`, `ceo`, …; auth/route nouns — `login`, `signup`,
`settings`, `profile`, `api`, `www`, `app`, …; app nouns —
`group`, `chat`, `dm`, `saved`, `everyone`, …; placeholders
— `null`, `undefined`, `anonymous`, `guest`, `user`, …),
any name whose separators-stripped form is on the list
(`x.group`, `x_group`, `a_dmin`), any name with a strong
impersonation token as a dot/underscore segment
(`official.team`, `xgroup_support`, `the.admin`), and any
name containing `xgroup`. It is not a general substring
blocklist (`admin123`, `supportive` stay claimable), and
place names are not reserved. A username binds a name to a
key; it is not a trust badge.

Availability (public, no proof):

- `GET /api/usernames/check?u=<name>` →
  `200 {ok:true, username:<normalised>, available:<bool>,
  reason:null|"taken"|"reserved"|"invalid"|"held"}`.
  A missing/malformed `u` is `available:false,
  reason:"invalid"`, still 200.
- `POST /api/usernames/check` body `{usernames:[...]}`
  (at most 20, strings only; more is
  `400 too_many_usernames`) →
  `200 {ok:true, results:{"<name as sent>":{available,
  reason}, ...}}`. Keys echo the strings exactly as sent.

Writes (signed proof required, group-meta/directory model).
`proof` is a signed Nostr kind-1 event; no tags are
required; its content is JSON binding the write, with `ts`
unix seconds (milliseconds tolerated) within 10 minutes of
server time. The signer pubkey IS the owner — there is no
pubkey body field to spoof:

```json
{"action":"username-claim","username":"<name>","ts":0}
{"action":"username-change","username":"<old>","newUsername":"<new>","ts":0}
{"action":"username-release","username":"<name>","ts":0}
```

- `POST /api/usernames/claim` body `{username, proof}` →
  `201 {ok:true, username, pubkey}`; claiming the name you
  already own is idempotent `200`. Errors: `400
  invalid_username` / `reserved_username`, `409 taken`,
  `409 held` (+ `heldUntil`), `409 already_have_username`
  (+ `currentUsername`) when the pubkey owns a different
  name, `403 proof_required` / `bad_proof` / `stale_proof`,
  `503 proof_unverifiable` when signature verification is
  unavailable (fails closed, like directory/group-meta).
- `POST /api/usernames/change` body `{username:<new>,
  proof}` → `200 {ok:true, username:<new>,
  previousUsername:<old>, heldUntil}`. Only the owner of
  the proof's old name may change (`403 not_owner`
  otherwise, + `currentUsername` when the signer owns a
  different name); changing to the same name is idempotent
  `200` with `heldUntil:null`. The swap is one transaction:
  the old name enters its 7-day hold and the new name
  activates atomically, so a failed change (taken/held/race)
  never strands the member nameless.
- `POST /api/usernames/release` body `{username, proof}` →
  `200 {ok:true, username, heldUntil}`. Owner only
  (`403 not_owner`, `404 not_found` for a name with no
  row); repeating your own release is idempotent and does
  not extend the hold.

Hold: a released or changed-away name stays `held` for
7 days for everyone **except** its previous owner, who may
reclaim it (claim, or change back to it) during the hold.
After `heldUntil` anyone may claim it; no cleanup job is
needed. Storage is one row per name: active rows carry
`pubkey` = owner and `held_until` NULL; held rows carry
`pubkey` NULL, `prev_pubkey` = previous owner and
`held_until`. One active name per pubkey is a database
UNIQUE KEY on `pubkey` (held rows are NULL there), and
claim/change lock the target + own rows `FOR UPDATE`, so
two racing claims for one name — or one pubkey racing
itself for two names — cannot both win; the loser gets the
409 above. A captured proof's worst case is a replay
inside its 10-minute window restoring the signer's own
previous state; it can never move a name to another key.

Reads:

- `GET /api/usernames/lookup?u=<name>` →
  `200 {ok:true, username, pubkey, code, name}` where
  `code`/`name` come from the directory row for that pubkey
  (4-char code, display name) or are `null` when there is
  no directory table/row. Unknown, malformed, reserved and
  held names are all the same `404 not_found`.
- `GET /api/usernames/mine?pubkey=<64hex>` →
  `200 {ok:true, username:<name|null>}` — the pubkey's
  ACTIVE name only (a held former name is not "mine");
  a malformed pubkey is `400 bad_pubkey`.

Rate limits (per-endpoint keys): check 300/min/IP, batch
check 60/min/IP, lookup/mine 120/min/IP each, writes
10/min/IP + 10/min/signer-pubkey. Before
`schema-usernames.sql` is imported every endpoint answers
`503 {ok:false, error:"usernames_unavailable"}` — check
never answers a false green — and `/health` reports
`usernames:false`; deploy order is flexible. Honest
limits: availability is public by design (the limits bound
enumeration, they do not prevent it), Sybil pubkeys are
cheap so one person can hold many names across identities,
and lookalike display names remain possible.

### Push contract

- Single server VAPID identity (`GET /api/vapid`); any
  group-meta VAPID key is ignored server-side.
- ONE browser subscription per device (single server key — the
  old per-room group keys fought over it and are gone client-side;
  legacy subscriptions are unsubscribed, re-made under the server
  key, and their old endpoint rows deleted via `oldEndpoint`).
  Subscriptions keyed `(endpoint, room)`: the client registers
  its full unmuted room interest (`rooms[]`, authoritative —
  rows outside it are deleted) plus its device pubkey (`pub`,
  `schema-push.sql`, feature-detected), so a first-contact DM
  reaches a device that has not opened that DM yet. The cron
  dedupes by endpoint: one device, one push per message.
- Endpoints allowlisted to real push services (FCM, Mozilla
  autopush, WNS `*.notify.windows.com`, Apple
  `web.push.apple.com` / `*.push.apple.com`), https only, no
  userinfo/IP literals; key shapes validated. The cron
  re-checks the allowlist before sending (SSRF guard) and
  deletes dead endpoints (404/410) in full.
- Payload is generic v2 `{v, g, t, u}` (+ generic from/preview
  for older workers): title = group name (app name for DMs),
  body "New message", `u` = exact-chat deep link (`/#g=<id>` or
  `/#d=<sender pubkey>`). No plaintext preview, no sender name.
  A tap focuses an open tab and navigates it to that chat.
  Consequence: closed-app keyword/mention matching cannot
  work from the server leg — privacy wins; the app still
  alerts on open.
- One push job per message (unique key + idempotent
  publish); cron lock (`GET_LOCK`) prevents double-sends
  from overlapping runs; ≤100 jobs, ≤500 sends, ~50 s per
  run; the sender's own device is skipped.

### Link unfurl contract — POST /api/unfurl

Body `{url}` → `{ok:true, title, description, image}` where
`image` is a re-hosted thumbnail URL or null, or
`{ok:false, error:"unfurl_failed"}` (429 when rate-limited:
30/min/IP).

Server-side fetch so recipients' browsers never touch the
linked site. Guards (`unfurl.php`, DOMDocument, no
dependencies): http/https only; no userinfo; default ports
only; invite links (`#g=`/`#d=`, app domains, `go.php`) and
credential/token query params refused; host resolved and
**every** IP must be public (private/reserved/CGNAT/
documentation/multicast blocked, IPv4 + IPv6); DNS pinning
via cURL `CURLOPT_RESOLVE` defeats rebinding while TLS
verification stays on; redirects re-validated per hop, max
3; 5 s timeout; 512 KB HTML cap; HTML content-type only;
no cookies/auth headers forwarded; User-Agent identifies
XGroup. `og:`/`twitter:`/`<title>` metadata parsed; the
`og:image` is fetched under the same guards, magic-checked,
resized to ≤800 px JPEG (GD; no GD → `image:null`, never a
hotlink) and stored under `public_html/thumbs/` with a
random name. Results cached by URL hash 7 days (failures
1 hour) in `unfurl_cache`; cron prunes expired rows/files.

## The code counter (4-char codes)

`POST /api/codes` returns `{ok:true, seq}` from one atomic
counter row (`counter_state`); the app maps seq → code
(seq 1 → "1NTP"). 409 `exhausted` at the 36^4 limit;
10/min/IP; rude codes burned server-side. The seed is a
deploy-time value, never auto-created at 0 (seq 1 is taken);
a missing row is 500 `counter_unavailable`, never a wrong
code. It replaced the Cloudflare Worker counter; leave the
worker running for old builds. Seeding procedure for a fresh
server: import `schema-codes.sql`, read the worker's seq
once (burns one code), insert `seq + 1000` as the safety
margin — full steps in git history of this file; the live
server is already seeded and must NOT be re-seeded.

## Rate limits (all per-endpoint keys)

| Endpoint | Limits |
|---|---|
| POST /messages | 240/min/IP, 120/min/pubkey, 3,000/min/room |
| GET /messages | 180/min/IP+room, 900/min/IP |
| POST /groups/meta | 30/min/IP, 10/min/room, 30/min/signer |
| GET /groups/meta, /groups/logo | 300/min/IP |
| POST /push/subscribe | 30/min/IP, 30/min/endpoint |
| POST /unfurl | 30/min/IP |
| POST /codes, auth | 10/min/IP each (separate keys); login also 30/10min/account |
| DELETE /messages | 60/min/IP |
| POST /rooms/admins | 30/min/IP |
| GET /auth/me | 120/min/IP |
| POST/DELETE /directory | 10/min/IP (shared write key) |
| GET /directory | 60/min/IP |
| GET /usernames/check | 300/min/IP |
| POST /usernames/check | 60/min/IP (<=20 names each) |
| POST /usernames/claim, /change, /release | 10/min/IP + 10/min/signer pubkey |
| GET /usernames/lookup, /mine | 120/min/IP each |

Keys are namespaced per endpoint, so publish traffic can no
longer exhaust the code/auth budgets from the same address
(the old shared `ip:` key did exactly that).

## Limits (honest)

- Polling, not realtime; shared-hosting process limits apply.
  A reliability/accounts layer, not wss replacement.
- Member cap counts distinct senders of server-routed
  messages (30-day window). Wss-only members don't count
  until they publish through the server. Sybil keypairs are
  cheap; the cap is not Sybil-proof.
- Server admin list ≠ app admin list; they can drift.
- View-once: per-recipient best-effort (claimed `pub`);
  E2EE view-once is app-governed; wss copies are app-governed.
- Read polling is unauthenticated (see poll contract).
- Push is generic by design; keyword/mention closed-app
  alerts don't fire from the server leg. Push delivery needs
  a real phone to prove; test browsers can't.
- Preview writes need the signed proof: app builds that
  predate it get 403 and the preview simply stays stale until
  a current build publishes. Chat is unaffected.
- The directory is a public code → pubkey/name/country
  lookup (rate-limited); entries exist only for members who
  published one, and a code whose owner never published (or
  deleted/moved) does not resolve.
- Usernames are public name → pubkey bindings (availability
  is checkable by design; rate limits bound enumeration).
  One name per pubkey, but Sybil pubkeys are cheap, so one
  person can hold many names across devices/identities; a
  name is an identity binding, not a trust badge, and
  lookalike display names remain possible. A held name
  frees itself after 7 days with no cleanup job.
- Storage: 30-day expiry + per-room trim above 200,000
  envelopes (oldest shed, ≤10,000/room/cron run).
- CORS allows only `https://x-group.is-a.dev` (final).
- Metadata (room, sender pubkey, timing, sizes) is visible
  to the server, as to any relay.
- Residual (needs a client contract change to close, not
  done in track B): read polling and push subscription are
  unauthenticated — anyone who knows a room id can poll its
  envelopes (E2EE ciphertext for DMs/v2; the room id is the
  capability for groups) and can claim a `pub` for view-once
  delivery or a push subscription, so view-once/push
  targeting is best-effort against a deliberate attacker who
  knows the ids. A signed read/subscribe proof would close
  this. Likewise a directory code can be squatted by whoever
  publishes it first (codes are predictable from the public
  permutation); binding code allocation to a signed pubkey
  reservation would close that. Proof replay inside the
  5–10 minute freshness windows can restore the signer's
  own previous state, never move anything to another key.

## Files

- `api.php` — router + all endpoints.
- `lib.php` — config, PDO, CORS, rate limits, tokens, envelope
  validation, image magic/normalisation, push-endpoint
  allowlist, schema feature-detection, code counter.
- `schnorr.php` — BIP340 Schnorr verification + Nostr event-id
  recomputation (GMP, bcmath fallback). No dependencies.
- `unfurl.php` — SSRF-guarded link preview fetch/parse/cache/
  thumbnail. DOMDocument + cURL + GD. No dependencies.
- `webpush.php` — VAPID (ES256 JWT) + RFC 8291 aes128gcm,
  openssl only.
- `go.php` — per-group share preview page (site root).
- `schema.sql` — fresh-install schema (hardening shape included).
- `schema-groups.sql` — group_meta (fresh installs).
- `schema-codes.sql` — counter table (seed separately; live
  server already seeded).
- `schema-hardening.sql` — migration for the live DB (run once).
- `schema-unfurl.sql` — unfurl cache (idempotent).
- `schema-directory.sql` — user directory (idempotent;
  feature-detected, deploy order flexible).
- `schema-usernames.sql` — unique usernames (idempotent;
  feature-detected, deploy order flexible).
- `schema-security.sql` — message tombstones (idempotent;
  feature-detected, deploy order flexible).
- `config.php.example` — copy to `config.php` on the server.
- `gen-vapid.php` — one-off keypair generator; delete after use.
- `.htaccess` — routes /api/* to api.php; blocks internals.

## Testing notes

- Harness: `harness/test-server-api.mjs` covers the app side
  plus static checks of this hardening round (pagination SQL,
  proof binding, allowlists, generic payload, SSRF guards,
  schema keys, README contracts) and of the directory round
  (sv11: routes, proof wiring, validation, upsert/conflict/
  move, lookup shape, rate limits, schema, removed-group
  preview, and a real signed directory proof shape) and of
  the usernames round (sv12: validation/reserved rules run
  against the list extracted from api.php, check/batch/claim/
  change/release/lookup/mine wiring, proof binding and auth
  failures, atomic claim/change SQL + unique keys, 7-day
  hold, rate limits, schema, and real signed username proof
  shapes) and of the security track B round (sv13:
  fail-closed publish, tombstones, atomic rate limits,
  CORS/token/login hardening, unfurl self-fetch and
  downgrade guards, CLI-only gen-vapid, .htaccess deny).
- No PHP binary on the build machine for this round: PHP was
  reviewed carefully and the Schnorr math validated via a
  Python port against nostr-tools-signed events. On the
  server, `php -l` each uploaded file if shell is available,
  then verify `/api/health` flags and run the live checks in
  the deploy section. First real push to a real phone remains
  the true push test.

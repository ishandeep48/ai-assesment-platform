# Security Boundaries — Code Execution & Data Handling

This document states exactly what the platform does and does not protect against. The
active sandbox backend and its tier are shown in the UI (top bar + Settings) and embedded
in every exported Markdown report. Nothing here is decorative.

## Threat model

The platform is **local-first** and supports **authenticated multi-user** operation: every
account gets an isolated slice of the data (see "Authentication and per-user isolation"
below). There are no fine-grained roles beyond `admin` and `user`, and an instance is still
a single trust domain — it is not designed to run strangers' code on shared infrastructure
without the caveats at the end of the web-hardening section. The code-execution goals are:

1. Untrusted/buggy candidate code must not escape its run (filesystem, network, processes,
   resources, secrets).
2. The user's own secrets (API keys, home-directory files) must not be readable by
   candidate code or leaked to the browser.
3. Hidden-test data must never reach the browser before submission — for any user.
4. One user's assessments, runs and chats must never be readable or mutable by another.

## Execution sandbox ladder (auto-detected at boot)

The server probes backends in order and uses the strongest available:

### 1. Docker (tier: strong) — used only if the daemon is reachable

```
docker run --rm --network none --memory 512m --cpus 1 --pids-limit 64 \
  --read-only --cap-drop ALL --security-opt no-new-privileges \
  --user <uid>:<gid> -v <workdir>:/work -w /work \
  --tmpfs /tmp:rw,size=64m dap-runner:latest /bin/sh -c '<compile or run>'
```

- Image: `debian:bookworm-slim` + `g++` + `time` (built once on first use, `dap-runner:latest`).
- **No network** (`--network none`), read-only rootfs, all capabilities dropped,
  `no-new-privileges`, tmpfs-only writes outside the mounted workdir.
- The container runs as the **invoking uid/gid** so the mounted volume is writable;
  isolation therefore comes from the container (namespaces, cgroups, caps), not from uid
  separation. On a shared machine, prefer a dedicated non-privileged user.
- Current status on the development machine: daemon present but socket not accessible to
  the user (EACCES) → this tier is reported unavailable and skipped.

### 2. bubblewrap (tier: moderate) — the tier verified on this machine

```
bwrap --ro-bind /usr /usr --ro-bind /etc /etc
      --ro-bind-try /usr/lib /lib --ro-bind-try /usr/lib64 /lib64
      --ro-bind-try /usr/bin /bin --ro-bind-try /usr/sbin /sbin
      --size 16777216 --tmpfs /home  --size 16777216 --tmpfs /root
      --size 16777216 --tmpfs /run   --size 16777216 --tmpfs /var
      --size 67108864 --tmpfs /tmp
      --dev /dev --proc /proc
      --bind <workdir> /work --chdir /work
      --clearenv --setenv PATH /usr/bin:/bin --setenv TMPDIR /work/tmp --setenv HOME /work
      --unshare-net --unshare-pid --unshare-ipc --unshare-uts --unshare-cgroup
      --die-with-parent
      -- /usr/bin/sh -c 'ulimit -t <cpu>; ulimit -v <mem>; ulimit -f <files>; exec ./prog'
```

Boundaries:

- **Filesystem:** only `/usr`, `/etc` (read-only) and the per-run workdir are visible.
  `/home`, `/root`, `/run`, `/var`, `/tmp` are masked with fresh tmpfs — the user's home
  directory (and anything in it, including SSH keys and browser profiles) is **not
  readable** by candidate code. `/dev` is a minimal devtmpfs; `/proc` is a fresh procfs.
  Note: `/etc` is bound read-only in full; world-readable system configuration is
  visible, but user secrets are not (they live under `/home`, which is masked).
- **Network:** new network namespace, no interfaces → no connectivity.
- **Processes:** new pid/ipc/uts/cgroup namespaces + `--die-with-parent` → no host
  process visibility, no orphans.
- **Environment:** `--clearenv` — no host environment variables (no API keys, no tokens).
- **Resources:** `ulimit -t` (CPU seconds), `-v` (address space KB), `-f` (file-size
  blocks) inside the sandbox, plus a wall-clock SIGKILL from the server
  (`cpuSec + 8s` per run; 45s compile cap). Output capped at 64 KiB per stream.
- **Lifecycle:** every run gets `data/runs/<uuid>/`, removed in a `finally` block; the
  server also sweeps stale run directories at boot.

Known limits (honest statement): bubblewrap is user-namespace isolation, not a hardened
VM/container boundary. A kernel 0-day in the userns/mount path would be a full escape;
`/usr` + `/etc` read access is broader than strictly minimal (needed by g++). This tier
is labelled **moderate** everywhere it is active.

### 3. Insecure fallback (tier: weak) — opt-in, clearly labelled

Only activates when `ENABLE_INSECURE_SANDBOX=true` (or `SANDBOX_BACKEND=insecure` is
forced with the opt-in set). Plain child process with `ulimit` caps, scrubbed env
(`PATH`, `HOME=<workdir>`), wall-clock kill, output caps. **No filesystem, network, or
process isolation** — candidate code can read the user's files and attempt network
access. When active: persistent red/warn banners in the UI, a warning in every report's
metadata section, and the tier is named in the report. This tier exists so the platform
remains usable on systems where namespaces are blocked; it must never be the default.

### No backend available

If none of the above is usable, code-execution endpoints return **503 with explicit
fix instructions** (docker group, userns support, or the opt-in). The rest of the app
(history, settings, reports of past runs) keeps working. Question generation also fails
loudly in this state — the platform never pretends a question was validated.

## Data handling

- **API keys / LLM credentials:** stored server-side in `data/app.db` — an instance default
  in the `settings` table (seeded from `.env`) plus a per-user override in `user_settings`.
  The REST API returns only `apiKeySet: true|false` — the key value is never serialized to
  any client, log, or report.
- **Hidden tests:** stored in the `tests` table (`kind='hidden'`). The client-facing
  assessment view is built field-by-field (allowlist projection) and never queries hidden
  rows outside the submit path. An automated leak test asserts hidden inputs/expected
  outputs and reference material never appear in any assessment response, before or
  after submission. Hidden inputs/outputs enter the Markdown report only if the
  educational-reveal option was enabled **before** submission (snapshot of the choice is
  stored at submit time).
- **Submitted code & history:** stored locally in SQLite (`data/app.db`). Snapshots,
  events, test runs, scores, and reports are local artifacts; nothing is uploaded.
- **The LLM server:** the only outbound network calls the platform makes are to the
  user-configured LLM endpoint (question generation, connection test, and AI-assistant
  turns). Requests carry the prompt and the user's settings; an assistant turn additionally
  includes the candidate's own code and the chat history. Treat your LLM server's trust
  level accordingly.

## Web hardening & deployment

The server sets defensive HTTP headers on every response and rate-limits the API. These
matter when the instance is reachable beyond a single trusted machine. Accounts and per-user
isolation (below) are what make multi-user access safe; the headers harden the transport.

**Security headers** (set on every response):

| Header | Value | Purpose |
| --- | --- | --- |
| `Content-Security-Policy` | `default-src 'self'`; script/worker may also use `blob:`; style allows `'unsafe-inline'` | Locks the page to the self-hosted bundle + Monaco's local worker. No CDN, no third-party origins. `frame-ancestors 'none'` + `object-src 'none'` block framing/embedding. |
| `X-Frame-Options` | `DENY` | Legacy clickjacking guard (belt to the CSP's `frame-ancestors`). |
| `X-Content-Type-Options` | `nosniff` | Stops MIME-sniffing. |
| `Referrer-Policy` | `strict-origin-when-cross-origin` | Limits referrer leakage. |
| `Permissions-Policy` | `camera=(), microphone=(), geolocation=()` | Disables unused browser features. |

**Rate limiting** — `express-rate-limit` on `/api`. Default **2000 requests / 5 min / IP**
(generous for a single user and the automated test suite). Override with
`DAP_RATE_LIMIT_MAX` and `DAP_RATE_LIMIT_WINDOW_MS`. Exceeding it returns `429` and a
`RateLimit-*` header is sent on every API response.

**SSRF guard on the LLM endpoint** — before any request to the configured LLM base URL the
server resolves the host and refuses non-`http(s)` schemes plus addresses that are
link-local / cloud-metadata (`169.254.0.0/16`, `fe80::/10`), multicast, reserved, or
unspecified. Loopback, RFC1918 private, and CGNAT (`100.64/10`, e.g. Tailscale) stay
**allowed** — a local / LAN / tailnet LLM is the intended deployment. This blocks the
classic `http://169.254.169.254/` credential-theft target while keeping local models working.

**Data retention (opt-in)** — set `DAP_RETENTION_DAYS=N` to automatically delete assessments
completed more than N days ago (their questions, tests, runs, snapshots, chats and events go
with them via foreign-key cascade). The currently-active assessment is never purged and
in-progress work is untouched. **Off by default** — nothing is ever deleted unless you ask.

### Caveats for exposing this beyond localhost

- **HTTPS is your reverse proxy's job.** The app serves plain HTTP. Put it behind
  Caddy / nginx / a tunnel for TLS; the headers above are sent regardless. Set
  `DAP_COOKIE_SECURE=1` so session cookies travel only over HTTPS.
- **LLM keys live server-side, per user.** Each account's LLM settings — including their API
  key — are stored in `data/app.db` (`user_settings`), layered over the instance default. The
  REST API masks the key (`apiKeySet`), but on a shared or public host these are secrets at
  rest that an admin with DB access could read. The planned client-side (BYOK) model — calling
  the LLM from the browser — would remove them from the server entirely.

## Authentication & per-user isolation

- **Accounts.** Users register with a username + password (min 8 chars). Passwords are
  hashed with Node's built-in **scrypt** (memory-hard, random per-user salt, timing-safe
  verification) — never stored or logged in plaintext. The **first** account registered on
  a database becomes the `admin` and adopts any pre-auth (legacy) assessments, so data that
  predates the feature is never orphaned.
- **Sessions.** Logging in issues an opaque random token stored server-side in the
  `sessions` table and delivered as an **httpOnly, SameSite=Lax** cookie (path `/`, 30-day
  expiry). The token is never exposed to page scripts, so XSS cannot read it; SameSite=Lax
  withholds it on cross-site requests (CSRF). Set `DAP_COOKIE_SECURE=1` behind a TLS proxy
  so the cookie travels only over HTTPS. Expired sessions are pruned at boot and lazily.
- **Per-user data isolation.** Every assessment carries a `user_id`. List, active,
  analytics and account-data operations are scoped to the caller, and every
  `/api/assessments/<id>…` route verifies ownership before touching a row — a non-owner
  gets `404` (not `403`), so assessment existence is not leaked. Derived rows (questions,
  tests, events, snapshots, runs, assistant messages) hang off the assessment via foreign
  keys, so they are isolated transitively. An automated test asserts one account cannot
  list, act on, or clear another's data.
- **Per-user settings.** Every authenticated user gets their own Settings page: their own LLM
  provider/key/model, scoring policy and new-assessment defaults. These are stored per account
  in `user_settings` and resolved as built-in defaults ← instance global ← the user's override,
  so an account with no override inherits the instance configuration. The API masks each key
  (`apiKeySet`). The only admin-only action is the sandbox re-probe (`POST /api/sandbox/reprobe`
  returns `403` for non-admins and its button is hidden). Every user also gets isolated
  assessments, analytics and a **profile** page (display name + "clear my data").
- **What this is not.** No email verification, no password reset, no per-account login
  lockout beyond the global API rate limit. Per-user API keys are stored server-side for now;
  the planned BYOK redesign (LLM calls made from the browser) is what would keep keys entirely
  client-side.

## The AI assistant (two contracts, one structural seam)

The candidate-facing assistant runs under a per-assessment contract (`reference` = read-only
C++ reference that helps the candidate understand and build but never writes their solution —
the MAIN mode; `collaborative` = also generates/debugs/reviews code on request —
EXPERIMENTAL). Both are enforced structurally, not just by prompting:

- **Context seam:** the assistant's context is assembled exclusively from
  candidate-visible fields (`formatProblemContext` / `buildAssistantContext`) — problem
  fields, chat history, and the code the candidate's client sends. The reference solution,
  bug explanations, hidden tests and scoring are never read into the assistant or the guard
  in either mode; an automated leak test asserts this.
- **Guard backstop:** every draft passes a context-aware BLOCK/PASS classification call
  (per-contract prompt) before the candidate sees it. The guard fails OPEN on infrastructure
  errors — safe precisely because the assistant structurally cannot see secrets, so a guard
  outage can never expose confidential material.
- **Read-only editor seam:** the assistant never writes to the candidate's code. The
  `POST /api/assessments/:id/assistant/insert` endpoint only records that the candidate
  explicitly inserted a generated block (an event attributed to the source message); the
  code itself reaches the editor client-side and is persisted through the normal save path.
  It executes nothing and accepts no code content for execution.
- **Budget enforcement:** per-assessment token budget, per-response output cap and request
  count are enforced server-side before each call; exhaustion blocks further requests (409)
  while the conversation, editor and test runs stay usable. Blocked and failed attempts are
  recorded as events; token figures are labelled actual vs estimated, never silently mixed.

No new code-execution surface is introduced by the assistant: only the candidate's own
final/working code is ever executed, through the same sandbox ladder as before.

## Resource limits (defaults)

| Limit | Value |
| --- | --- |
| Compile CPU | 30s (wall cap 45s) |
| Per-test CPU | 2s visible / 3s hidden (wall cap +8s) |
| Address space | 512 MB (`ulimit -v`) |
| File writes | 8 MB (`ulimit -f`, run phase) |
| Stdout/stderr capture | 64 KiB per stream, then truncated+flagged |
| Docker memory | 512 MB cgroup |
| Docker pids | 64 |

## Reporting honesty

Every report states: sandbox backend + tier, the scoring formula verbatim, objective vs
subjective separation, and that scores do not predict any official examination result.
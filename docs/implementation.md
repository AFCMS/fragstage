# Fragstage: research and implementation plan

## Delivery order

1. Prove the host: find Steam app 730, validate native Linux files and Build ID, probe real Btrfs reflinks, provision a separate versioned server and load the pinned plugin stack. Smoke-test on loopback before enabling Tailscale access.
2. Persist participants, Steam IDs, scheduled series, and per-match assignments separately. Generate the 9–10-person bracket and make manual result entry and correction reliable.
3. Use a user-level CS2 process, narrow RCON operations, and MatchZy for match setup, display names and results. Validate halftime, overtime, reconnect and account reuse on real clients.
4. Project committed tournament state into the seven OBS Browser Source layouts. Test OBS actions with a mock and then verify the designated PCs and remote overlay URLs.

## Web

Keep the existing project and Vite's normal React development server. Proxy only `/api` to Hono on loopback without rewriting the URL. This preserves React Fast Refresh, avoids CORS, and leaves Vite's navigation fallback intact. In production Hono serves assets and Vite's generated HTML from a client-only root. Missing assets and API routes stay 404. Vite's manifest integration is useful when the backend owns the HTML; here it adds a second HTML owner for no benefit. Use React Router in declarative mode. Provisioning scripts run independently of web startup with Node's `--import @oxc-node/core/register`.

Export Hono RPC types from chained routes and import them type-only in the SPA. Validate writes and enforce authorization on the server. Keep overlay SSE read-only: on connection send the full current snapshot, emit subsequent snapshots after commit, send heartbeat comments, and unsubscribe on disconnect. Node 26's synchronous SQLite API fits a single-process workload here; use prepared statements and transactions. Keep the database, game and any secrets outside the static root.

Sources: [Vite proxy](https://vite.dev/config/server-options#server-proxy), [Vite backend integration](https://vite.dev/guide/backend-integration.html), [Hono Node adapter](https://hono.dev/docs/getting-started/nodejs#serve-static-files), [React Router](https://reactrouter.com/start/declarative/routing), [Oxc Node](https://github.com/oxc-project/oxc-node), [Hono RPC](https://hono.dev/docs/guides/rpc), [Hono SSE](https://hono.dev/docs/helpers/streaming#streamsse), [Node 26 SQLite](https://nodejs.org/docs/latest-v26.x/api/sqlite.html).

## CS2, Btrfs, and plugins

Read Steam's library list and each `appmanifest_730.acf`, including for a manually supplied app directory. Validate the Linux executable and actual payload, not just the app ID. Valve documents SteamCMD as a way to obtain app 730; reusing the files from the native client is a hypothesis to validate on the host. A public server's registration is a separate concern; don't fetch or write Steam credentials or runtime files.

Btrfs alone does not prove a specific file reflinks. Probe a real game file into the destination filesystem, then use GNU `cp --archive --reflink=always`. Never hardlink to the client or silently fall back to a space-consuming copy. Stage next to the destination and publish under a directory keyed by Steam Build ID and plugin manifest. A failed stage leaves previous builds intact.

Pin Metamod:Source 2.0.0-git1494, CounterStrikeSharp 1.0.381 with its runtime, and standalone MatchZy 0.9.3. MatchZy's bundled CounterStrikeSharp 1.0.376 crashes at map load on the host's Linux CS2 build 27459479; standalone 1.0.381 includes the [Linux startup fix](https://github.com/roflmuffin/CounterStrikeSharp/issues/1502). With the corrected stack, `de_nuke` reached a running loopback server and both plugins reported loaded. CounterStrikeSharp 1.0.381 also crashed during shutdown, with or without MatchZy; vanilla CS2 shut down cleanly. Upstream tracks [the Linux exit crash](https://github.com/roflmuffin/CounterStrikeSharp/issues/1481); the [proposed fix](https://github.com/roflmuffin/CounterStrikeSharp/pull/1482) was not in a released build. Automated restart, real client play, and multi-map transitions are not validated.

MatchZy source supports `wingman: true`, `players_per_team: 1`, per-side readiness, map selection, initial sides and match lifecycle commands. A synthetic match config with one placeholder player per side loaded on the provisioned stack and the engine reported `game_mode = 2`. It writes Steam ID to name overrides for the engine's forced-names file; verify display on actual clients, reconnect, and successive assignments before relying on it. Its result webhook is best-effort (no retry); reconcile with its match/map/player records and keep the Fragstage database authoritative. Don't write a C# plugin unless a real match exposes an essential gap.

Sources: [Valve dedicated servers](https://developer.valvesoftware.com/wiki/Counter-Strike_2/Dedicated_Servers), [GNU cp](https://www.gnu.org/software/coreutils/manual/html_node/cp-invocation.html), [FICLONE](https://man7.org/linux/man-pages/man2/FICLONE.2const.html), [CounterStrikeSharp setup](https://docs.cssharp.dev/docs/guides/getting-started.html), [Metamod release](https://github.com/alliedmodders/metamod-source/releases/tag/2.0.0.1494), [MatchZy 0.9.3 source](https://github.com/shobhit-pathak/MatchZy/tree/0.9.3).

## Brackets and broadcasting

Prefer evaluating `brackets-manager` with `inner_outer` seeding in a 16-slot stage (7 or 6 top-seed byes for 9 or 10 entrants). It models child games for BO1/3/5 and handles advancement. Don't enable `balanceByes` on top of that seeding. Reject corrections that invalidate already-started descendants unless the organizer explicitly resolves them. Persist scheduling, assignments and audit history in Fragstage. Compared with `duel`, this avoids implementing series mechanics; a browser bracket renderer should not be authoritative.

OBS WebSocket v5 supports scenes, inputs, recording, streaming and virtual camera. Use one backend client per configured OBS instance. Probe supported requests and browser input kind on connect. Store which sources Fragstage created per scene collection, and don't overwrite existing sources or claim a matching name as ownership. OBS needs an overlay URL reachable from each PC, not Fragstage's loopback address. Keep passwords server-side and use the existing LAN/Tailscale.

Sources: [brackets-manager](https://github.com/Drarig29/brackets-manager.js), [seeding implementation](https://github.com/Drarig29/brackets-manager.js/blob/main/src/ordering.ts), [duel](https://github.com/clux/duel), [OBS WebSocket protocol](https://github.com/obsproject/obs-websocket/blob/master/docs/generated/protocol.md), [obs-websocket-js](https://github.com/obs-websocket-community-projects/obs-websocket-js), [OBS Browser Source](https://obsproject.com/kb/browser-source).

## Visual direction

Use a broadcast rundown rather than interchangeable cards: ink navy, raised slate, cool white, and pale orange cues. Keep the main event left-aligned and put system checks in a narrow right column; stack in reading order on mobile. Broadcast routes must contain no dashboard navigation or controls.

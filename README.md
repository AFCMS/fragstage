# Fragstage

A self-hosted web app and native CS2 server setup for small tournaments. This
first slice provisions the dedicated server, reports installed builds, and
provides the organizer and broadcast routes. Tournament administration and live
OBS integration are not implemented yet; the overlay routes are previews.

## Provision CS2

Use an ordinary Linux x86-64 user, Node 26, pnpm 12, GNU coreutils, tar, and unzip.
Install the native Linux version of CS2 in Steam. Let Steam finish updating
before provisioning; no SteamCMD or game download is performed by Fragstage.

```sh
pnpm install --frozen-lockfile
pnpm cs2:setup --check
pnpm cs2:setup
```

By default the installs live under `.fragstage/cs2`. Point `--source` to an
alternate Steam `steamapps/common` game directory if needed. If Steam is on
another Btrfs filesystem, set `--destination` to a separate directory on Steam's
filesystem, outside its Steam libraries, and set `FRAGSTAGE_CS2_DIR` to the same
directory for the web app. If a full-size local copy is acceptable, opt in with
`--allow-full-copy`; this never downloads the game. Use `--archives` to read the
pinned files from a local directory instead of downloading them. Their
checksums are always validated against [the manifest](resources/plugins.lock.json).

Run setup again after Steam updates. A new Steam Build ID or plugin manifest
creates a new directory. Older installs are left in place for recovery; choose
the new build only after testing it. Steam files must never be edited to
configure the dedicated instance.

Use the path printed by setup:

```sh
pnpm cs2:run --build /path/to/installed-build --smoke
pnpm cs2:run --build /path/to/installed-build --map de_nuke
```

The launch preset uses Wingman mode and binds to loopback by default. Smoke
testing checks that the map runs and the plugins answer before requesting
shutdown. Start without `--smoke` for the interactive CS2 console; enter
`quit` to stop it. `--bind` selects a specific IPv4 interface. Keep it on
loopback until you're ready to test access over the existing LAN or Tailscale.

To configure a local duel, save a match description like this, replacing the
illustrative Steam IDs and labels with the actual competitors' assignments:

```json
{
  "id": 1,
  "mode": "wingman",
  "teams": [
    { "name": "Alpha", "players": [{ "steamId": "76561202255233023", "alias": "Alice" }] },
    { "name": "Bravo", "players": [{ "steamId": "76561202255233022", "alias": "Charlie" }] }
  ],
  "maps": [{ "name": "de_nuke", "firstTeamSide": "ct" }]
}
```

Run `pnpm cs2:match --build /path/to/installed-build --input match.json` and
enter the printed command in the dedicated server console. This writes a new
MatchZy config into the clone without overwriting an existing match file.

**Host result:** Steam Build ID 27459479 started `de_nuke` in Wingman mode
with the locked plugins and accepted a synthetic one-player-per-side match
config. The CounterStrikeSharp process crashed during shutdown on this build.
Real players and multi-map play have not been tested.

## Web

For development, run `pnpm dev:api` in one terminal and `pnpm dev` in another.
Vite serves the frontend and proxies `/api` to Hono.

For production, run `pnpm build` then `pnpm start`. Hono listens on
`127.0.0.1:3000` and serves both the generated Vite assets and the API.
The host can run it under a user-level systemd unit; use the actual paths from
`command -v node` and your checkout:

```ini
[Unit]
Description=Fragstage web
After=network.target

[Service]
WorkingDirectory=/absolute/path/to/fragstage
ExecStart=/absolute/path/to/node dist/server/index.js
Restart=on-failure

[Install]
WantedBy=default.target
```

After building, save it as `~/.config/systemd/user/fragstage.service` and run
`systemctl --user daemon-reload` and `systemctl --user enable --now fragstage`.
This example does not publish the organizer interface, start a game, or enable
OBS access remotely.

## Checks and design notes

```sh
pnpm exec vitest run
pnpm lint:check
pnpm format:check
pnpm build
pnpm dlx @hono/cli routes server/app.ts
```

See [the implementation plan](docs/implementation.md) for the plugin
evaluation, web architecture, remaining integration work and sources.

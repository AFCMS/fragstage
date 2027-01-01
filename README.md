# Fragstage

A self-hosted web app and native CS2 server setup for small tournaments.
Save a tournament roster and configure Steam accounts shared across tournaments,
then generate a single-elimination bracket and start each CS2 match from the
match editor. MatchZy can fill in bracket scores automatically; live OBS
integration is not implemented yet.

## Provision CS2

Use an ordinary Linux x86-64 user, Node 26, pnpm 12, GNU coreutils, tar, unzip,
`flock` (from util-linux), and a .NET SDK that can build .NET 10 projects
for the live alias plugin.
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
`quit` to stop it. `--bind` selects an IPv4 address or `0.0.0.0` for all
interfaces. Keep it on loopback until you're ready to test access over the
existing LAN or Tailscale.

To configure a local duel, save a match description like this, replacing the
illustrative Steam IDs and labels with the actual competitors' assignments:

```json
{
  "id": 1,
  "mode": "wingman",
  "roundsToWin": 9,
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
If `roundsToWin` is omitted, the game mode's default is used.

**Host result:** Steam Build ID 27459479 started `de_nuke` in Wingman mode
with the locked plugins and accepted a synthetic one-player-per-side match
config. The CounterStrikeSharp process crashed during shutdown on this build.
Real players and multi-map play have not been tested.

## Web

For development, run `pnpm dev:api` in one terminal and `pnpm dev` in another.
Vite serves the frontend and proxies `/api` to Hono.

For production, run `pnpm build` then `pnpm start`. Hono listens on
`127.0.0.1:3000` and serves both the generated Vite assets and the API.

1. Open **Tournaments** at <http://127.0.0.1:3000/tournaments> in production, or
   `/tournaments` on the local Vite origin. Create a tournament and use **Add
   participant** for everyone who will play. Participants do not need their
   own Steam accounts.
2. Open **Steam accounts** in the organizer navigation. Add each shared account
   once with a label and its 17-digit SteamID64. Optionally choose a default
   account for each station. These settings apply across tournaments, and
   existing per-tournament Steam accounts are imported on first use. Rosters
   and settings persist in SQLite at `.fragstage/tournaments.sqlite3`; set
   `FRAGSTAGE_TOURNAMENT_DB` to use another file on the host.
3. Use **Open bracket** from the saved tournament. Choose manual seeding
   (move players up or down) or a random draw and pick best of 1, 3 or 5.
   The bracket uses everyone on the roster and gives first-round byes to
   the highest seeds as needed. Generation saves the seeds and series format
   in SQLite and locks the participant list. To add or remove participants
   after a draw, use **Duplicate tournament**. The copy has the saved
   participants but no bracket or results; the original is unchanged.
4. On a ready bracket pairing, use **Configure match** to prefill the
   one-player-per-side lineup and series. Check that each player is assigned to
   the Steam account signed in at their station. You can override the defaults
   per match. The editor remembers the last assignments for that tournament in
   the same browser tab; saving new Steam settings resets those remembered defaults
   for subsequent matches.
5. Click **Start CS2** for the first pairing and connect the stations once.
   When a series finishes, Fragstage records the maps won from MatchZy's
   result and advances the winner. Open the next pairing, choose its maps
   and click **Load next match** to use the same server. Players can stay
   connected; a map change gives them the normal CS2 loading screen.
6. If no result arrives, or a match is canceled, use **Record score**
   in the bracket when there is a result to record. You can correct
   a score until a later result depends on it. An automatic score never
   replaces a result already recorded by the organizer.

In **Match format**, set **Rounds to win (per map)** to change the regulation
win target. The CS2 defaults are 9 in Wingman and 13 in Competitive.
A regulation tie still uses the server's overtime rules. This setting applies
to every map in the series and can change when loading the next match.

Choose the build, game mode, maps and starting sides as before. Manual
entry is still available in the [match editor](http://127.0.0.1:3000/match)
for standalone matches. **Save match JSON** downloads
that match only, not the whole tournament roster, and **Load match JSON**
restores it without starting the server.

MatchZy uses SteamID64 and the configured starting sides to enforce team
assignments. Selecting the wrong team in CS2 is blocked; players already on
a team are moved to their assigned side when a match loads on the current map.
There is no need to type `.ready` for matches loaded through Fragstage.
MatchZy starts a countdown (10 seconds by default) once all Steam accounts
listed in the match have joined their assigned sides. If a player leaves
during the countdown, it stops until both teams are complete again.

Fragstage refreshes in-game player aliases for already-connected Steam accounts
when MatchZy confirms the new match. For an older dedicated installation, stop
CS2 and rerun `pnpm cs2:setup` to add the alias plugin before starting again.

**Load next match** is available after MatchZy clears the previous series and
requires the same installation and game mode. If the load is not confirmed,
Fragstage checks what MatchZy has loaded. If no match is loaded, correct the
configuration and use **Load next match** again. If the wrong match or map
is loaded, use **Cancel match** to abandon it without a winner, then load
the corrected match once MatchZy reports the server is ready. This does not
restart CS2. **Stop CS2** ends the session or lets you switch the build or
game mode. Closing Hono also stops the server.

### Let a computer on your LAN join

1. On the host, run `ip -br -4 address show scope global`. Choose the IPv4
   address on the Ethernet or Wi-Fi network shared with the other computer,
   not a Docker or VPN interface. For example, if it is `10.0.1.49`:

   ```sh
   pnpm build
   FRAGSTAGE_CS2_BIND=10.0.1.49 FRAGSTAGE_CS2_PORT=27015 pnpm start
   ```

   Stop any existing Fragstage instance first. In development, apply those
   variables to `pnpm dev:api`; run `pnpm dev` separately as usual.

2. On the host, open the match editor at <http://127.0.0.1:3000/match> and
   click **Start CS2**. When the match is ready, open the developer console
   in CS2 on the other computer and enter:

   ```text
   connect 10.0.1.49:27015
   ```

3. If the connection times out, check that the computers are on the same
   LAN and the Wi-Fi network does not isolate clients. If the host firewall
   is blocking the game, allow inbound UDP port `27015` on the LAN interface
   or from the local subnet. No router port forwarding or Tailscale is needed.

You can set `FRAGSTAGE_CS2_BIND=0.0.0.0` to listen on all IPv4 interfaces.
Players still connect to the host's LAN IP, never to `0.0.0.0`.
The organizer UI stays on loopback. For a game without the UI, use
`pnpm cs2:run --build /path/to/installed-build --bind 10.0.1.49 --port 27015 --map de_nuke`.

#### Fedora Wi-Fi hotspot: CS2 is ready, but the client cannot connect

Use the host's **hotspot IPv4 address**, not its Ethernet address. On the host
where this was diagnosed, the hotspot was `wlp7s0` at `10.42.0.1`. Bind CS2 to
that address or to `0.0.0.0`.

Fedora's firewalld can block UDP `27015` on a NetworkManager hotspot even
when Fragstage says **Match ready**. On the host, run
`firewall-cmd --get-active-zones` to check the hotspot's zone. If it is
`nm-shared`, allow the game port there:

```sh
sudo firewall-cmd --zone=nm-shared --add-port=27015/udp --timeout=2h
```

Use your configured game port if it differs from `27015`. This opens only
the game port in the hotspot zone and expires after two hours. No CS2 restart
is needed for the firewall change. On the other PC, open the CS2 developer
console and enter the hotspot address:

```text
connect 10.42.0.1:27015
```

### Run the web app as a service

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
The service does not publish the organizer interface or enable OBS access
remotely. It only starts CS2 when requested through the match editor.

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

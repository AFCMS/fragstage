import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import type { TournamentBracket } from "../shared/tournament-bracket.ts";
import { createApp } from "./app.ts";
import { createCs2Session, matchZyEventsPath, matchZyTokenHeader } from "./cs2-session.ts";
import { createTournamentStore } from "./tournament-store.ts";

const origin = "http://localhost:5173";
const route = "/api/cs2/session";
const buildId = "7400-123456abcdef";
const match = {
  id: 21,
  mode: "wingman",
  teams: [
    { name: "Alpha", players: [{ steamId: "76561202255233023", alias: "Alice" }] },
    { name: "Bravo", players: [{ steamId: "76561202255233022", alias: "Charlie" }] },
  ],
  maps: [{ name: "de_inferno", firstTeamSide: "t" }],
};

describe("CS2 match editor API", () => {
  let directory: string;
  let game: string;
  let app: ReturnType<typeof createApp>;
  let session: ReturnType<typeof createCs2Session>;
  let store: ReturnType<typeof createTournamentStore>;

  beforeEach(async () => {
    vi.stubEnv("FRAGSTAGE_CS2_BIND", "127.0.0.1");
    vi.stubEnv("FRAGSTAGE_CS2_PORT", "27015");
    directory = await mkdtemp(join(tmpdir(), "fragstage-session-"));
    game = join(directory, buildId, "game");
    await mkdir(join(game, "csgo/maps"), { recursive: true });
    await writeFile(join(game, "csgo/maps/de_inferno.vpk"), "");
    await writeFile(join(game, "csgo/maps/de_nuke.vpk"), "");
    await writeFile(
      join(directory, buildId, ".fragstage-install.json"),
      JSON.stringify({
        buildId: "7400",
        manifestHash: "123456abcdef" + "0".repeat(52),
        reflink: true,
        plugins: [],
      }),
    );
    await writeFile(
      join(game, "cs2.sh"),
      [
        "#!/bin/sh",
        'printf "%s\\n" "$@" > arguments.txt',
        'printf "%s\\n" "$$" >> launches.txt',
        "printf \"Network socket 'server' opened on port 27015\\n\"",
        "while read -r command path; do",
        '  case "$command" in',
        "    status) printf 'Server:  Running [%s:27015]\\n' \"$FRAGSTAGE_CS2_BIND\" ;;",
        '    get5_status) if [ -f series-ended ]; then printf \'{"plugin_version":"0.15.0","gamestate":"none"}\\n\'; fi ;;',
        '    matchzy_loadmatch) rm -f series-ended; cp "csgo/$path" received.json;',
        "      match_id=$(sed -E 's/.*\"matchid\":([0-9]+).*/\\1/' received.json)",
        '      printf "[LoadMatchFromJSON] Success with matchid: %s!\\n" "$match_id" ;;',
        "    quit) exit 0 ;;",
        "  esac",
        "done",
      ].join("\n"),
      { mode: 0o700 },
    );
    session = createCs2Session(directory);
    store = createTournamentStore(":memory:");
    app = createApp(directory, async () => [], session, store);
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await session?.shutdown();
    store?.close();
    if (directory) await rm(directory, { recursive: true, force: true });
  });

  function post(
    path: string,
    value: unknown,
    headers: Record<string, string> = { Origin: origin },
    target = origin,
  ) {
    return app.request(target + path, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(value),
    });
  }

  function start(value: unknown = { buildId, match }, requestOrigin = origin, target = origin) {
    return post(route, value, { Origin: requestOrigin }, target);
  }

  test("launches the chosen map and only reports ready after loading the saved match", async () => {
    expect((await start()).status).toBe(202);
    expect((await start()).status).toBe(409);
    await vi.waitFor(
      async () => {
        const response = await app.request(origin + route);
        expect(await response.json()).toMatchObject({
          phase: "running",
          matchId: 21,
          map: "de_inferno",
          address: "127.0.0.1:27015",
        });
      },
      { timeout: 3_000 },
    );
    const argumentsUsed = await readFile(join(game, "arguments.txt"), "utf8");
    expect(argumentsUsed).toContain("+game_mode\n2\n+map\nde_inferno\n");
    const loaded: unknown = JSON.parse(await readFile(join(game, "received.json"), "utf8"));
    expect(loaded).toMatchObject({ players_per_team: 1, num_maps: 1, map_sides: ["team1_t"] });

    const stopped = await app.request(origin + route, {
      method: "DELETE",
      headers: { Origin: origin },
    });
    expect(await stopped.json()).toMatchObject({ phase: "stopping" });
    await vi.waitFor(() => {
      expect(session.status()).toMatchObject({ phase: "idle" });
    });
    expect(await readdir(join(game, "csgo"))).toEqual(["maps"]);
  });

  test("accepts a wildcard bind but does not publish it as a connect address", async () => {
    vi.stubEnv("FRAGSTAGE_CS2_BIND", "0.0.0.0");
    const started = await start();
    expect({ status: started.status, body: await started.json() }).toMatchObject({
      status: 202,
      body: { phase: "starting" },
    });
    await vi.waitFor(async () => {
      const response = await app.request(origin + route);
      const status = await response.json();
      expect(status).toMatchObject({ phase: "running", port: 27015 });
      expect(status).not.toHaveProperty("address");
    });
    const argumentsUsed = await readFile(join(game, "arguments.txt"), "utf8");
    expect(argumentsUsed).toContain("-ip\n0.0.0.0\n-port\n27015\n+sv_lan\n1\n");
  });

  test("rejects cross-origin requests, non-loopback hosts, and untrusted inputs", async () => {
    expect((await start(undefined, "https://example.test")).status).toBe(403);
    expect((await start(undefined, "https://example.test", "https://example.test")).status).toBe(
      403,
    );
    expect((await start({ buildId: "../other", match })).status).toBe(400);
    expect(
      (
        await start({
          buildId,
          match: { ...match, maps: [{ name: "de_inferno;quit", firstTeamSide: "ct" }] },
        })
      ).status,
    ).toBe(400);
    expect(session.status()).toEqual({ phase: "idle" });
  });

  test("does not launch if the selected map is absent from the build", async () => {
    expect(
      (
        await start({
          buildId,
          match: { ...match, maps: [{ name: "de_train", firstTeamSide: "ct" }] },
        })
      ).status,
    ).toBe(202);
    await vi.waitFor(() => {
      expect(session.status()).toMatchObject({
        phase: "failed",
        message: "de_train is not installed in the selected CS2 build.",
      });
    });
    expect(await readdir(game)).toEqual(["cs2.sh", "csgo"]);
  });

  test("imports an authenticated series result and loads another map on the same server", async () => {
    const participants = [
      { id: "00000000-0000-4000-8000-000000000001", name: "Alice" },
      { id: "00000000-0000-4000-8000-000000000002", name: "Charlie" },
    ];
    const tournament = store.create({ name: "Station cup", participants, accounts: [] });
    const bracketPath = "/api/tournaments/" + tournament.id + "/bracket";
    const created = await post(bracketPath, {
      rosterRevision: tournament.revision,
      participantIds: participants.map(({ id }) => id),
      seeding: "manual",
      bestOf: 1,
    });
    expect(created.status).toBe(201);
    const { bracket } = (await created.json()) as { bracket: TournamentBracket };
    const fixture = bracket.rounds[0]!.matches[0]!;
    const pairing = { tournamentId: tournament.id, matchId: fixture.id };
    expect((await start({ buildId, match, pairing })).status).toBe(409);
    const config = { ...match, id: fixture.gameId };
    expect((await start({ buildId, match: config, pairing })).status).toBe(202);
    await vi.waitFor(() => expect(session.status()).toMatchObject({ phase: "running" }));
    const loaded = JSON.parse(await readFile(join(game, "received.json"), "utf8")) as {
      cvars: { get5_remote_log_header_value: string };
    };
    const event = {
      event: "series_end",
      matchid: config.id,
      winner: { team: "team1" },
      team1_series_score: 1,
      team2_series_score: 0,
    };
    const headers = { [matchZyTokenHeader]: loaded.cvars.get5_remote_log_header_value };
    expect((await post(matchZyEventsPath, event)).status).toBe(403);
    expect((await post(matchZyEventsPath, { ...event, matchid: 21 }, headers)).status).toBe(204);
    expect(session.status().scores).toBeUndefined();
    expect((await post(matchZyEventsPath, event, headers)).status).toBe(204);
    expect((await post(matchZyEventsPath, event, headers)).status).toBe(204);
    expect(await (await app.request(origin + bracketPath)).json()).toMatchObject({
      bracket: { revision: 2, champion: participants[0] },
    });

    await writeFile(join(game, "series-ended"), "");
    await vi.waitFor(() =>
      expect(session.status()).toMatchObject({ phase: "between", scores: [1, 0] }),
    );
    expect((await start({ buildId, match: { ...match, mode: "competitive" } })).status).toBe(409);
    expect(
      (
        await start({
          buildId,
          match: { ...match, id: 22, maps: [{ name: "de_nuke", firstTeamSide: "ct" }] },
        })
      ).status,
    ).toBe(202);
    await vi.waitFor(() =>
      expect(session.status()).toMatchObject({ phase: "running", matchId: 22, map: "de_nuke" }),
    );
    expect((await readFile(join(game, "launches.txt"), "utf8")).trim().split("\n")).toHaveLength(1);
    const next = JSON.parse(await readFile(join(game, "received.json"), "utf8")) as unknown;
    expect(next).toMatchObject({
      matchid: 22,
      maplist: ["de_nuke"],
      team1: { players: { "76561202255233023": "Alice" } },
    });
  });
});

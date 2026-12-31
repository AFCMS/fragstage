import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { createApp } from "./app.ts";
import { createCs2Session } from "./cs2-session.ts";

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

  beforeEach(async () => {
    vi.stubEnv("FRAGSTAGE_CS2_BIND", "127.0.0.1");
    vi.stubEnv("FRAGSTAGE_CS2_PORT", "27015");
    directory = await mkdtemp(join(tmpdir(), "fragstage-session-"));
    game = join(directory, buildId, "game");
    await mkdir(join(game, "csgo/maps"), { recursive: true });
    await writeFile(join(game, "csgo/maps/de_inferno.vpk"), "");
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
        "printf \"Network socket 'server' opened on port 27015\\n\"",
        "while read -r command path; do",
        '  case "$command" in',
        "    status) printf 'Server:  Running [%s:27015]\\n' \"$FRAGSTAGE_CS2_BIND\" ;;",
        '    matchzy_loadmatch) cp "csgo/$path" received.json; printf "[LoadMatchFromJSON] Success with matchid: 21!\\n" ;;',
        "    quit) exit 0 ;;",
        "  esac",
        "done",
      ].join("\n"),
      { mode: 0o700 },
    );
    session = createCs2Session(directory);
    app = createApp(directory, async () => [], session);
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await session?.shutdown();
    if (directory) await rm(directory, { recursive: true, force: true });
  });

  function start(value = { buildId, match }, requestOrigin = origin, target = origin) {
    return app.request(target + route, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: requestOrigin },
      body: JSON.stringify(value),
    });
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
});

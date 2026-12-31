import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { access, lstat, mkdtemp, rm, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { createInterface } from "node:readline";

import { buildInUseExitCode, launchCs2, serverAddress } from "../scripts/cs2-process.ts";
import type { MatchConfig } from "../scripts/match-config.ts";
import { toMatchZyConfig } from "../scripts/match-config.ts";
import type { BracketResult } from "../shared/tournament-bracket.ts";
import { isSeriesScore } from "../shared/tournament-bracket.ts";
import { readBuild } from "./builds.ts";

type Scores = BracketResult["scores"];
type Address = ReturnType<typeof serverAddress.parse>;

interface SessionStatus {
  phase: "idle" | "starting" | "running" | "between" | "loading" | "stopping" | "failed";
  buildId?: string;
  matchId?: number;
  map?: string;
  port?: number;
  address?: string;
  message?: string;
  scores?: Scores;
  resultMessage?: string;
}

export const matchZyEventsPath = "/api/cs2/events";
export const matchZyTokenHeader = "X-Fragstage-Match";

interface Attempt {
  match: MatchConfig;
  token: string;
  onResult?: (scores: Scores) => Promise<boolean>;
  reported?: boolean;
}

interface Game {
  buildId: string;
  address: Address;
  controller: AbortController;
  attempt: Attempt;
  maps?: string[];
  load?: (attempt: Attempt) => void;
  done?: Promise<void>;
}

function missingMap(match: MatchConfig, maps: string[]) {
  const unavailable = match.maps.find(({ name }) => !maps.includes(name));
  return unavailable
    ? unavailable.name + " is not installed in the selected CS2 build."
    : undefined;
}

function matchStatus(phase: SessionStatus["phase"], game: Game): SessionStatus {
  const { address, attempt } = game;
  return {
    phase,
    buildId: game.buildId,
    matchId: attempt.match.id,
    map: attempt.match.maps[0]!.name,
    port: address.port,
    // A wildcard is a listen address, not a destination for players.
    ...(address.bind !== "0.0.0.0" && { address: address.bind + ":" + address.port }),
  };
}

async function serveMatches(
  active: Game,
  update: (phase: "running" | "between") => void,
  directory?: string,
) {
  const {
    buildId,
    address,
    controller: { signal },
  } = active;
  const first = active.attempt;
  const { game, csgo, info } = await readBuild(buildId, directory).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new Error("The selected CS2 build is no longer installed.");
    }
    throw error;
  });
  active.maps = info.maps;
  const unavailable = missingMap(first.match, info.maps);
  if (unavailable) throw new Error(unavailable);
  const launcher = join(game, "cs2.sh");
  if (!(await lstat(launcher)).isFile())
    throw new Error("The CS2 launcher must be a regular file.");
  await access(launcher, constants.X_OK);
  signal.throwIfAborted();

  const staging = await mkdtemp(join(csgo, "fragstage-web-"));
  try {
    let fileNumber = 0;
    async function stage(attempt: Attempt) {
      const filename = "match-" + ++fileNumber + ".json";
      const config = {
        ...toMatchZyConfig(attempt.match),
        cvars: {
          get5_remote_log_url: "http://127.0.0.1:3000" + matchZyEventsPath,
          get5_remote_log_header_key: matchZyTokenHeader,
          get5_remote_log_header_value: attempt.token,
        },
      };
      await writeFile(join(staging, filename), JSON.stringify(config), { flag: "wx", mode: 0o600 });
      signal.throwIfAborted();
      return basename(staging) + "/" + filename;
    }

    const firstConfig = await stage(first);
    const { child, closed, stop } = launchCs2(game, {
      ...address,
      mode: first.match.mode,
      map: first.match.maps[0]!.name,
    });
    signal.addEventListener("abort", stop, { once: true });
    let listening = false;
    let started = false;
    let pendingId: number | undefined;
    let failure: Error | undefined;
    let stagingNext: Promise<void> | undefined;

    function fail(error: Error) {
      failure = error;
      stop();
    }

    function send(command: string) {
      if (!signal.aborted && !child.stdin.writableEnded) child.stdin.write(command + "\n");
    }

    const probe = setInterval(() => {
      if (pendingId !== undefined) return;
      if (started) send("get5_status");
      else if (listening) send("status");
    }, 750);
    let timeout = setTimeout(() => {
      fail(new Error("CS2 or MatchZy did not report a ready match."));
    }, 35_000);

    active.load = (attempt) => {
      // Ignore idle replies to polls sent before this load began.
      pendingId = attempt.match.id;
      timeout = setTimeout(
        () => fail(new Error("MatchZy did not confirm the next match.")),
        20_000,
      );
      stagingNext = stage(attempt)
        .then((path) => send("matchzy_loadmatch " + path))
        .catch((error: unknown) => {
          if (!signal.aborted) fail(error instanceof Error ? error : new Error(String(error)));
        });
    };

    const outputs = [child.stdout, child.stderr].map((input) =>
      createInterface({ input, crlfDelay: Infinity }),
    );
    for (const output of outputs) {
      output.on("line", (line: string) => {
        if (signal.aborted || failure) return;
        listening ||= line.includes("Network socket 'server' opened on port " + address.port);
        if (
          !started &&
          pendingId === undefined &&
          line.includes("Server:  Running [" + address.bind + ":" + address.port + "]")
        ) {
          pendingId = first.match.id;
          send("matchzy_loadmatch " + firstConfig);
        } else if (
          pendingId !== undefined &&
          line.includes("[LoadMatchFromJSON] Success with matchid: " + pendingId + "!")
        ) {
          clearTimeout(timeout);
          pendingId = undefined;
          started = true;
          update("running");
        } else if (
          started &&
          pendingId === undefined &&
          line.startsWith('{"plugin_version":') &&
          line.includes('"gamestate":"none"')
        ) {
          update("between");
        }
      });
    }

    try {
      const [code, exitSignal] = await closed;
      if (code === buildInUseExitCode) throw new Error("This CS2 build is already in use.");
      if (failure) throw failure;
      if (code !== 0) {
        const detail = exitSignal ?? code;
        if (signal.aborted) return "CS2 stopped with exit status " + detail + ".";
        const operation = started
          ? "CS2 exited unexpectedly"
          : "CS2 exited before loading the match";
        throw new Error(operation + " (" + detail + ").");
      }
      if (!started && !signal.aborted) throw new Error("CS2 exited before loading the match.");
      return "CS2 is stopped.";
    } finally {
      signal.removeEventListener("abort", stop);
      clearInterval(probe);
      clearTimeout(timeout);
      for (const output of outputs) output.close();
      await stagingNext;
    }
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

export function createCs2Session(directory?: string) {
  const attempts = new Map<string, Attempt>();
  let state: SessionStatus = { phase: "idle" };
  let active: Game | undefined;
  let shuttingDown = false;

  function retire(attempt: Attempt) {
    // A series_end can arrive after MatchZy has already reset for the next match.
    setTimeout(() => attempts.delete(attempt.token), 90_000).unref();
  }

  function start(buildId: string, match: MatchConfig, onResult?: Attempt["onResult"]) {
    if (shuttingDown) return "The CS2 server is shutting down.";
    if (active && state.phase !== "between")
      return "Wait for the current series to finish, or stop CS2 to abandon it.";
    if (active && (active.buildId !== buildId || active.attempt.match.mode !== match.mode))
      return "Keep the current build and game mode, or stop CS2 to change them.";
    const unavailable = active?.maps && missingMap(match, active.maps);
    if (unavailable) return unavailable;

    const address =
      active?.address ??
      serverAddress.parse({
        bind: process.env.FRAGSTAGE_CS2_BIND ?? "127.0.0.1",
        port: process.env.FRAGSTAGE_CS2_PORT ?? 27015,
      });
    if (onResult) {
      // If the operator replays a pairing, a late result from its previous run must not score it.
      for (const [token, previous] of attempts) {
        if (previous.onResult && previous.match.id === match.id) attempts.delete(token);
      }
    }
    const attempt: Attempt = { match, token: randomUUID(), onResult };
    attempts.set(attempt.token, attempt);
    if (active?.load) {
      retire(active.attempt);
      active.attempt = attempt;
      state = matchStatus("loading", active);
      active.load(attempt);
      return;
    }

    const game: Game = { buildId, address, attempt, controller: new AbortController() };
    active = game;
    state = matchStatus("starting", game);
    game.done = serveMatches(
      game,
      (phase) => {
        state = { ...state, phase };
      },
      directory,
    )
      .then((message) => {
        state = { phase: "idle", message };
      })
      .catch((error: unknown) => {
        state =
          error === game.controller.signal.reason
            ? { phase: "idle", message: "CS2 startup canceled." }
            : {
                ...state,
                phase: "failed",
                message: error instanceof Error ? error.message : String(error),
              };
      })
      .finally(() => {
        retire(game.attempt);
        active = undefined;
      });
  }

  function stop() {
    if (active && !active.controller.signal.aborted) {
      state = { ...state, phase: "stopping" };
      active.controller.abort();
    }
    return state;
  }

  async function reportResult(
    token: string,
    matchId: number,
    winner: "team1" | "team2" | "none",
    scores: Scores,
  ) {
    const attempt = attempts.get(token);
    if (!attempt || attempt.match.id !== matchId || attempt.reported) return;
    attempt.reported = true;

    const won =
      winner === "team1" ? scores[0] > scores[1] : winner === "team2" && scores[1] > scores[0];
    const valid = won && isSeriesScore(scores, attempt.match.maps.length);
    let resultMessage =
      "MatchZy reported no valid series winner. Record the result manually if needed.";
    if (valid) {
      resultMessage = "Series score received from MatchZy.";
      if (attempt.onResult) {
        const saved = await attempt.onResult(scores).catch(() => false);
        resultMessage = saved
          ? "Bracket updated from MatchZy."
          : "Bracket score was not changed. Check the pairing or record the result manually.";
      }
    }
    if (active?.attempt === attempt)
      state = { ...state, scores: valid ? scores : undefined, resultMessage };
  }

  return {
    start,
    stop,
    status: () => state,
    acceptsEvents: (token: string) => attempts.has(token),
    reportResult,
    async shutdown() {
      shuttingDown = true;
      stop();
      await active?.done;
      attempts.clear();
    },
  };
}

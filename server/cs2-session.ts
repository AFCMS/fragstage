import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { access, lstat, mkdtemp, rm, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { createInterface } from "node:readline";

import { liveAliasesPlugin } from "../scripts/cs2-aliases.ts";
import { buildInUseExitCode, launchCs2, serverAddress } from "../scripts/cs2-process.ts";
import type { MatchConfig } from "../scripts/match-config.ts";
import { toMatchZyConfig } from "../scripts/match-config.ts";
import type { BracketResult } from "../shared/tournament-bracket.ts";
import { isSeriesScore } from "../shared/tournament-bracket.ts";
import { readBuild } from "./builds.ts";
import { readMatchZyStatus } from "./matchzy-status.ts";

type Scores = BracketResult["scores"];
type Address = ReturnType<typeof serverAddress.parse>;

interface SessionStatus {
  phase:
    | "idle"
    | "starting"
    | "running"
    | "between"
    | "loading"
    | "checking"
    | "blocked"
    | "canceling"
    | "stopping"
    | "failed";
  buildId?: string;
  matchId?: number;
  map?: string;
  port?: number;
  address?: string;
  message?: string;
  scores?: Scores;
  resultMessage?: string;
  cancelTarget?: { matchId: number; key: string };
}

type MatchUpdate = Pick<SessionStatus, "phase" | "message" | "cancelTarget">;
type Load = { kind: "load"; id: number; problem?: string };
type Cancel = { kind: "cancel"; timedOut?: boolean };

export const matchZyEventsPath = "/api/cs2/events";
export const matchZyTokenHeader = "X-Fragstage-Match";

interface Attempt {
  match: MatchConfig;
  token: string;
  onResult?: (scores: Scores) => Promise<boolean>;
  reported?: boolean;
  cancelRequested?: boolean;
}

interface Game {
  buildId: string;
  address: Address;
  controller: AbortController;
  attempt: Attempt;
  maps?: string[];
  load?: (attempt: Attempt) => void;
  cancel?: () => void;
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
  update: (change: MatchUpdate) => void,
  matchTimeoutMs: number,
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
  const canRefreshAliases = await access(join(csgo, liveAliasesPlugin), constants.R_OK).then(
    () => true,
    () => false,
  );
  signal.throwIfAborted();

  const staging = await mkdtemp(join(csgo, "fragstage-web-"));
  try {
    let fileNumber = 0;
    async function stage(attempt: Attempt) {
      const filename = "match-" + ++fileNumber + ".json";
      const matchConfig = toMatchZyConfig(attempt.match);
      const config = {
        ...matchConfig,
        cvars: {
          ...matchConfig.cvars,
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
    let serverReady = false;
    let startupTimedOut = false;
    let pending: Load | Cancel | undefined;
    let expectedPath: string | undefined;
    let observed: { id: number; path: string; key: string } | undefined;
    let query: { marker: string; lastSentAt: number; seen: boolean } | undefined;
    let stagingNext: Promise<void> | undefined;

    function send(command: string) {
      if (!signal.aborted && !child.stdin.writableEnded) child.stdin.write(command + "\n");
    }

    function checkMatchZy() {
      const now = performance.now();
      if (query && now - query.lastSentAt < Math.min(matchTimeoutMs, 3_000)) return;
      // Reuse the tag until a reply arrives. Only a load or cancel invalidates older replies.
      query ??= { marker: "fragstage_status_" + randomUUID(), lastSentAt: now, seen: false };
      query.lastSentAt = now;
      send("echo " + query.marker + "\nget5_status");
    }

    const probe = setInterval(() => {
      if (pending?.kind === "load" && !pending.problem) return;
      if (serverReady) checkMatchZy();
      else if (listening) send("status");
    }, 750);
    let timeout = setTimeout(() => {
      startupTimedOut = true;
      stop();
    }, 35_000);

    function publish(phase: MatchUpdate["phase"], message?: string, cancelable = false) {
      update({
        phase,
        message,
        cancelTarget:
          cancelable && observed ? { matchId: observed.id, key: observed.key } : undefined,
      });
    }

    function checkLoad(load: Load, problem: string) {
      if (pending !== load || signal.aborted) return;
      clearTimeout(timeout);
      load.problem = problem;
      publish("checking", problem + " Checking what is loaded on the server.");
      checkMatchZy();
    }

    function showLoaded(id: number, path: string, message?: string) {
      clearTimeout(timeout);
      pending = undefined;
      observed = { id, path, key: randomUUID() };
      if (id === active.attempt.match.id && path === expectedPath) {
        if (canRefreshAliases) send("fragstage_apply_aliases " + path);
        const notice = canRefreshAliases
          ? message
          : [
              message,
              "To refresh names without reconnecting, update this dedicated build with pnpm cs2:setup.",
            ]
              .filter(Boolean)
              .join(" ");
        publish("running", notice, true);
      } else {
        if (canRefreshAliases) send("fragstage_clear_aliases");
        publish(
          "blocked",
          "MatchZy has a different match loaded. Wait for it to finish or cancel it.",
          true,
        );
      }
    }

    function applyStatus(status: NonNullable<ReturnType<typeof readMatchZyStatus>>) {
      if (status.state === "empty") {
        if (!pending && !observed) return;
        clearTimeout(timeout);
        const message =
          pending?.kind === "load"
            ? "MatchZy has no match loaded. Check the configuration and try again."
            : pending?.kind === "cancel"
              ? "Match cleared. The CS2 server is still running."
              : undefined;
        pending = undefined;
        observed = undefined;
        if (canRefreshAliases) send("fragstage_clear_aliases");
        publish("between", message);
        return;
      }
      if (pending?.kind === "cancel" && !pending.timedOut) return;
      if (!pending && observed?.id === status.id && observed.path === status.path) return;
      const message =
        pending?.kind === "cancel"
          ? "MatchZy has not cleared this match. You can try canceling it again."
          : pending?.kind === "load"
            ? "MatchZy confirmed the match is loaded."
            : undefined;
      showLoaded(status.id, status.path, message);
    }

    function beginLoad(attempt: Attempt, config: Promise<string>) {
      const load: Load = { kind: "load", id: attempt.match.id };
      pending = load;
      observed = undefined;
      query = undefined;
      expectedPath = undefined;
      // Allow staging to finish before starting the confirmation clock. Never send a load
      // command after its state has already been resolved.
      stagingNext = config
        .then((path) => {
          if (pending !== load || signal.aborted) return;
          expectedPath = path;
          send("matchzy_loadmatch " + path);
          timeout = setTimeout(() => {
            checkLoad(load, "MatchZy did not confirm the match load.");
          }, matchTimeoutMs);
        })
        .catch(() => {
          checkLoad(load, "Could not write the match configuration.");
        });
    }

    active.load = (attempt) => beginLoad(attempt, stage(attempt));
    active.cancel = () => {
      const cancel: Cancel = { kind: "cancel" };
      pending = cancel;
      query = undefined;
      publish("canceling");
      send("get5_endmatch");
      checkMatchZy();
      timeout = setTimeout(() => {
        cancel.timedOut = true;
        publish("checking", "MatchZy did not confirm cancellation. Checking what is loaded.");
        checkMatchZy();
      }, matchTimeoutMs);
    };

    const outputs = [child.stdout, child.stderr].map((input) =>
      createInterface({ input, crlfDelay: Infinity }),
    );
    for (const output of outputs) {
      output.on("line", (line: string) => {
        if (signal.aborted || startupTimedOut) return;
        listening ||= line.includes("Network socket 'server' opened on port " + address.port);
        if (
          !serverReady &&
          line.includes("Server:  Running [" + address.bind + ":" + address.port + "]")
        ) {
          clearTimeout(timeout);
          serverReady = true;
          beginLoad(first, Promise.resolve(firstConfig));
        } else if (pending?.kind === "load" && !pending.problem && expectedPath) {
          if (line.includes("[LoadMatchFromJSON] Success with matchid: " + pending.id + "!"))
            showLoaded(pending.id, expectedPath);
          else if (
            /\[LoadMatch\] (?:A match is already setup|Provided file does not exist)|\[LoadMatch - FATAL\]/.test(
              line,
            )
          )
            checkLoad(pending, "MatchZy rejected the match load.");
        } else if (query) {
          const marker = line.trim().replace(/^\[Console\] /, "");
          if (marker.startsWith("fragstage_status_")) query.seen = marker === query.marker;
          else if (query.seen) {
            const status = readMatchZyStatus(line);
            if (status) {
              query = undefined;
              applyStatus(status);
            }
          }
        }
      });
    }

    try {
      const [code, exitSignal] = await closed;
      if (code === buildInUseExitCode) throw new Error("This CS2 build is already in use.");
      if (startupTimedOut) throw new Error("CS2 did not report a running server.");
      if (code !== 0) {
        const detail = exitSignal ?? code;
        if (signal.aborted) return "CS2 stopped with exit status " + detail + ".";
        const operation = serverReady
          ? "CS2 exited unexpectedly"
          : "CS2 exited before loading the match";
        throw new Error(operation + " (" + detail + ").");
      }
      if (!serverReady && !signal.aborted) throw new Error("CS2 exited before loading the match.");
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

export function createCs2Session(directory?: string, matchTimeoutMs = 20_000) {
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
      return "Wait for MatchZy to clear the current match before loading another.";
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
      (change) => {
        state = { ...state, ...change };
      },
      matchTimeoutMs,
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
                cancelTarget: undefined,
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
      state = { ...state, phase: "stopping", cancelTarget: undefined };
      active.controller.abort();
    }
    return state;
  }

  function cancelMatch(key: string) {
    if (!active?.cancel || state.cancelTarget?.key !== key)
      return "The loaded match has changed or is not confirmed. Check the server status.";
    active.attempt.cancelRequested = true;
    active.cancel();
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
    if (winner === "none" && attempt.cancelRequested) return;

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
    cancelMatch,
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

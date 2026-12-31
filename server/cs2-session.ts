import { constants } from "node:fs";
import { access, lstat, mkdtemp, rm, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";

import { buildInUseExitCode, launchCs2, serverAddress } from "../scripts/cs2-process.ts";
import type { MatchConfig } from "../scripts/match-config.ts";
import { toMatchZyConfig } from "../scripts/match-config.ts";
import { readBuild } from "./builds.ts";

interface SessionStatus {
  phase: "idle" | "starting" | "running" | "stopping" | "failed";
  matchId?: number;
  map?: string;
  port?: number;
  address?: string;
  message?: string;
}

async function runMatch(
  buildId: string,
  match: MatchConfig,
  map: string,
  address: ReturnType<typeof serverAddress.parse>,
  signal: AbortSignal,
  onRunning: () => void,
  directory?: string,
) {
  const { game, csgo, info } = await readBuild(buildId, directory).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new Error("The selected CS2 build is no longer installed.");
    }
    throw error;
  });
  const unavailable = match.maps.find(({ name }) => !info.maps.includes(name));
  if (unavailable)
    throw new Error(unavailable.name + " is not installed in the selected CS2 build.");
  const launcher = join(game, "cs2.sh");
  if (!(await lstat(launcher)).isFile())
    throw new Error("The CS2 launcher must be a regular file.");
  await access(launcher, constants.X_OK);
  signal.throwIfAborted();

  const staging = await mkdtemp(join(csgo, "fragstage-web-"));
  try {
    const config = toMatchZyConfig(match);
    await writeFile(join(staging, "match.json"), JSON.stringify(config), {
      flag: "wx",
      mode: 0o600,
    });
    signal.throwIfAborted();
    const { child, closed, stop } = launchCs2(game, { ...address, mode: match.mode, map });
    signal.addEventListener("abort", stop, { once: true });
    let listening = false;
    let sentConfig = false;
    let loaded = false;
    let startupError: string | undefined;
    const probe = setInterval(() => {
      if (listening && !sentConfig && !child.stdin.writableEnded) child.stdin.write("status\n");
    }, 500);
    const timeout = setTimeout(() => {
      startupError = sentConfig
        ? "MatchZy did not confirm the match configuration."
        : "CS2 did not report a running server.";
      stop();
    }, 35_000);

    for (const stream of [child.stdout, child.stderr]) {
      let tail = "";
      stream.setEncoding("utf8").on("data", (chunk: string) => {
        const output = tail + chunk;
        tail = output.slice(-256);
        listening ||= output.includes("Network socket 'server' opened on port " + address.port);
        if (signal.aborted || child.stdin.writableEnded) return;
        if (
          !sentConfig &&
          output.includes("Server:  Running [" + address.bind + ":" + address.port + "]")
        ) {
          sentConfig = true;
          clearInterval(probe);
          child.stdin.write("matchzy_loadmatch " + basename(staging) + "/match.json\n");
        }
        if (
          !loaded &&
          sentConfig &&
          output.includes("[LoadMatchFromJSON] Success with matchid: " + match.id + "!")
        ) {
          loaded = true;
          clearTimeout(timeout);
          onRunning();
        }
      });
    }

    try {
      const [code, exitSignal] = await closed;
      if (code === buildInUseExitCode) throw new Error("This CS2 build is already in use.");
      if (startupError) throw new Error(startupError);
      if (code !== 0) {
        const detail = exitSignal ?? code;
        if (signal.aborted) return "CS2 stopped with exit status " + detail + ".";
        const operation = loaded
          ? "CS2 exited unexpectedly"
          : "CS2 exited before loading the match";
        throw new Error(operation + " (" + detail + ").");
      }
      if (!loaded && !signal.aborted) throw new Error("CS2 exited before loading the match.");
      return "CS2 is stopped.";
    } finally {
      signal.removeEventListener("abort", stop);
      clearInterval(probe);
      clearTimeout(timeout);
    }
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

export function createCs2Session(directory?: string) {
  let state: SessionStatus = { phase: "idle" };
  let active: { controller: AbortController; done: Promise<void> } | undefined;
  let shuttingDown = false;

  function start(buildId: string, match: MatchConfig) {
    if (active || shuttingDown) return false;
    const map = match.maps[0]!.name;
    const address = serverAddress.parse({
      bind: process.env.FRAGSTAGE_CS2_BIND ?? "127.0.0.1",
      port: process.env.FRAGSTAGE_CS2_PORT ?? 27015,
    });
    const matchInfo = {
      matchId: match.id,
      map,
      port: address.port,
      // A wildcard is a listen address, not a destination for players.
      ...(address.bind !== "0.0.0.0" && { address: address.bind + ":" + address.port }),
    };
    const controller = new AbortController();
    state = { phase: "starting", ...matchInfo };
    const done = runMatch(
      buildId,
      match,
      map,
      address,
      controller.signal,
      () => {
        state = { phase: "running", ...matchInfo };
      },
      directory,
    )
      .then((message) => {
        state = { phase: "idle", message };
      })
      .catch((error: unknown) => {
        state =
          error === controller.signal.reason
            ? { phase: "idle", message: "CS2 startup canceled." }
            : {
                phase: "failed",
                message: error instanceof Error ? error.message : String(error),
                ...matchInfo,
              };
      })
      .finally(() => {
        active = undefined;
      });
    active = { controller, done };
    return true;
  }

  function stop() {
    if (active && !active.controller.signal.aborted) {
      state = { ...state, phase: "stopping" };
      active.controller.abort();
    }
    return state;
  }

  return {
    start,
    stop,
    status: () => state,
    async shutdown() {
      shuttingDown = true;
      stop();
      await active?.done;
    },
  };
}

import { spawn } from "node:child_process";
import { once } from "node:events";
import { constants } from "node:fs";
import { access, readFile, realpath } from "node:fs/promises";
import { isIPv4 } from "node:net";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { z } from "zod";

const config = z.object({
  port: z.coerce.number().int().min(1024).max(65535),
  map: z.string().regex(/^[a-z0-9_]{1,48}$/),
  bind: z
    .string()
    .refine((value) => isIPv4(value) && value !== "0.0.0.0", "Specify one IPv4 interface"),
});

async function main() {
  const { values } = parseArgs({
    options: {
      build: { type: "string" },
      bind: { type: "string" },
      port: { type: "string" },
      map: { type: "string" },
      smoke: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help) {
    console.log(
      "Usage: pnpm cs2:run --build <provisioned directory> [--bind <IPv4>] [--port <port>] [--map <map>] [--smoke]",
    );
    return;
  }
  if (!values.build)
    throw new Error("Pass the installed directory printed by pnpm cs2:setup as --build.");
  const { bind, port, map } = config.parse({
    bind: values.bind ?? "127.0.0.1",
    port: values.port ?? (values.smoke ? 27025 : 27015),
    map: values.map ?? "de_nuke",
  });
  if (values.smoke && bind !== "127.0.0.1") throw new Error("Smoke testing is loopback-only.");
  const build = await realpath(values.build);
  const receipt = z
    .object({ buildId: z.string().regex(/^[1-9]\d*$/) })
    .parse(JSON.parse(await readFile(join(build, ".fragstage-install.json"), "utf8")));
  const game = join(build, "game");
  const launcher = join(game, "cs2.sh");
  await access(launcher, constants.X_OK);
  console.log(
    "Starting CS2 build " + receipt.buildId + " on " + bind + ":" + port + " (" + map + ").",
  );

  const child = spawn(
    launcher,
    [
      "-dedicated",
      "-console",
      "-nobreakpad",
      "-ip",
      bind,
      "-port",
      String(port),
      "+sv_lan",
      "1",
      "+game_type",
      "0",
      "+game_mode",
      "2",
      "+map",
      map,
    ],
    { cwd: game, detached: true, stdio: ["pipe", "pipe", "pipe"] },
  );
  const closed = once(child, "close") as Promise<[number | null, NodeJS.Signals | null]>;
  child.stdout.pipe(process.stdout);
  child.stderr.pipe(process.stderr);
  // The engine can close its console early on a failed launch.
  child.stdin.on("error", (error: NodeJS.ErrnoException) => {
    if (error.code !== "EPIPE" && error.code !== "ERR_STREAM_DESTROYED")
      console.error(error.message);
  });

  let stopping: NodeJS.Timeout | undefined;
  function stop() {
    if (stopping) return;
    child.stdin.end("quit\n");
    stopping = setTimeout(() => {
      if (!child.pid) return;
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ESRCH") console.error(String(error));
      }
    }, 7_000);
  }

  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);

  let serverReady = false;
  let counterStrikeSharp = false;
  let matchzy = false;
  let listening = false;
  let tail = "";
  function inspectConsole(bytes: Buffer) {
    // Keep enough text to handle any marker split across stream chunks.
    const output = tail + bytes.toString("utf8");
    serverReady ||= output.includes("Server:  Running [" + bind + ":" + port + "]");
    counterStrikeSharp ||= /\[[0-9]+\] CounterStrikeSharp \(v/.test(output);
    matchzy ||= /\[MatchZy [\d.]+ LOADED\]/.test(output);
    tail = output.slice(-256);
    listening ||= output.includes("Network socket 'server' opened on port " + port);
    if (serverReady && counterStrikeSharp && matchzy) stop();
  }

  let deadline: NodeJS.Timeout | undefined;
  let probe: NodeJS.Timeout | undefined;
  if (values.smoke) {
    child.stdout.on("data", inspectConsole);
    child.stderr.on("data", inspectConsole);
    probe = setInterval(() => {
      if (listening && !stopping) child.stdin.write("status\nmeta list\ncss_plugins list\n");
    }, 1_000);
    deadline = setTimeout(stop, 25_000);
  } else {
    process.stdin.pipe(child.stdin, { end: false });
  }

  try {
    const [exitCode, signal] = await closed;
    if (values.smoke && (!serverReady || !counterStrikeSharp || !matchzy)) {
      throw new Error("Smoke test did not observe a running map and both plugins.");
    }
    if (values.smoke)
      console.log(
        "Loopback startup verified: Wingman map, Metamod, CounterStrikeSharp and MatchZy.",
      );
    if (exitCode !== 0) throw new Error("CS2 did not exit cleanly (" + (signal ?? exitCode) + ").");
  } finally {
    clearTimeout(deadline);
    clearTimeout(stopping);
    clearInterval(probe);
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
    if (!values.smoke) {
      process.stdin.unpipe(child.stdin);
      process.stdin.pause();
    }
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});

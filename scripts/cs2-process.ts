import { spawn } from "node:child_process";
import { once } from "node:events";
import { isIPv4 } from "node:net";
import { join } from "node:path";

import { z } from "zod";

export const serverAddress = z.object({
  port: z.coerce.number().int().min(1024).max(65535),
  bind: z.string().refine(isIPv4, "Specify an IPv4 address"),
});

export const buildInUseExitCode = 73;

export function launchCs2(
  game: string,
  {
    bind,
    port,
    map,
    mode,
  }: z.infer<typeof serverAddress> & {
    map: string;
    mode: "wingman" | "competitive";
  },
) {
  const child = spawn(
    "flock",
    [
      "--nonblocking",
      "--no-fork",
      "--conflict-exit-code",
      String(buildInUseExitCode),
      join(game, ".fragstage-server.lock"),
      // A pipe otherwise buffers status and match confirmations when console output is quiet.
      "stdbuf",
      "-oL",
      "-eL",
      join(game, "cs2.sh"),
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
      mode === "wingman" ? "2" : "1",
      "+map",
      map,
    ],
    { cwd: game, detached: true, stdio: ["pipe", "pipe", "pipe"] },
  );
  let stopping: NodeJS.Timeout | undefined;
  let finished = false;
  const closed = (once(child, "close") as Promise<[number | null, NodeJS.Signals | null]>).finally(
    () => {
      finished = true;
      clearTimeout(stopping);
    },
  );
  // The engine can close its console early on a failed launch.
  child.stdin.on("error", (error: NodeJS.ErrnoException) => {
    if (error.code !== "EPIPE" && error.code !== "ERR_STREAM_DESTROYED")
      console.error(error.message);
  });

  function stop() {
    if (stopping || finished) return;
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

  return { child, closed, stop };
}

import { execFile as execFileCallback } from "node:child_process";
import { access, mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { buildInUseExitCode } from "./cs2-process.ts";

const execFile = promisify(execFileCallback);
const counterStrikeSharp = "addons/counterstrikesharp";
export const liveAliasesPlugin =
  counterStrikeSharp + "/plugins/FragstageAliases/FragstageAliases.dll";

export async function installLiveAliases(build: string, workspace: string) {
  const game = join(build, "game");
  const csgo = join(game, "csgo");
  const api = join(csgo, counterStrikeSharp, "api/CounterStrikeSharp.API.dll");
  await access(api);
  const project = fileURLToPath(
    new URL("../plugins/FragstageAliases/FragstageAliases.csproj", import.meta.url),
  );
  const output = join(workspace, "aliases-output");
  try {
    await execFile("dotnet", [
      "build",
      project,
      "--artifacts-path",
      join(workspace, "dotnet"),
      "--output",
      output,
      "--configuration",
      "Release",
      "-p:CounterStrikeSharpApi=" + api,
    ]);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT")
      throw new Error("Install a .NET 10-compatible SDK to build the Fragstage alias plugin.");
    throw error;
  }
  const target = join(csgo, liveAliasesPlugin);
  await mkdir(dirname(target), { recursive: true });
  const assembly = join(output, "FragstageAliases.dll");
  // Use the same lock as the launcher so an existing server never hot-loads a new binary.
  await execFile("flock", [
    "--nonblocking",
    "--conflict-exit-code",
    String(buildInUseExitCode),
    join(game, ".fragstage-server.lock"),
    "mv",
    "--force",
    "--no-target-directory",
    "--",
    assembly,
    target,
  ]).catch((error: unknown) => {
    if ((error as { code?: number }).code === buildInUseExitCode)
      throw new Error("Stop CS2 before updating the alias plugin on its dedicated build.");
    throw error;
  });
}

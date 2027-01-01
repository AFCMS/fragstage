import { execFile as execFileCallback } from "node:child_process";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import {
  access,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  rmdir,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs, promisify } from "node:util";

import { z } from "zod";

import { installLiveAliases } from "./cs2-aliases.ts";
import { discoverSteam, filesystem, inspectSteamApp, probeFile, within } from "./steam.ts";

const execFile = promisify(execFileCallback);
const installRoot = fileURLToPath(new URL("../.fragstage/cs2/", import.meta.url));
const gameinfo = "game/csgo/gameinfo.gi";
const metamodPath = /^([ \t]*)Game[ \t]+csgo\/addons\/metamod[ \t]*\r?$/m;
const installedFiles = [
  "addons/metamod/bin/linuxsteamrt64/metamod.2.cs2.so",
  "addons/metamod/counterstrikesharp.vdf",
  "addons/counterstrikesharp/bin/linuxsteamrt64/counterstrikesharp.so",
  "addons/counterstrikesharp/plugins/MatchZy/MatchZy.dll",
].map((path) => "game/csgo/" + path);

const lockSchema = z.strictObject({
  platform: z.literal("linux-x64"),
  archives: z
    .array(
      z.strictObject({
        file: z.string().regex(/^[a-z0-9-]+\.(tar\.gz|zip)$/),
        versions: z.record(z.string(), z.string()),
        url: z.url({ protocol: /^https$/ }),
        sha256: z.string().regex(/^[a-f0-9]{64}$/),
      }),
    )
    .min(1),
});

function digest(data: string | Buffer) {
  return createHash("sha256").update(data).digest("hex");
}

function missing(error: unknown) {
  return (error as NodeJS.ErrnoException).code === "ENOENT";
}

async function canonicalDestination(path: string): Promise<string> {
  const parent = dirname(path);
  try {
    return await realpath(path);
  } catch (error) {
    if (!missing(error) || parent === path) throw error;
    // A dangling symlink is not a missing directory we should create.
    const entry = await lstat(path).catch((error: unknown) => {
      if (!missing(error)) throw error;
    });
    if (entry) throw new Error("Refusing to use a dangling symlink as the destination.");
    return join(await canonicalDestination(parent), basename(path));
  }
}

async function checkTree(directory: string): Promise<void> {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.isDirectory()) await checkTree(join(directory, entry.name));
    else if (!entry.isFile())
      throw new Error("Unexpected non-regular file: " + join(directory, entry.name));
  }
}

function enableMetamod(contents: string) {
  if (metamodPath.test(contents)) return contents;
  const anchor = /^([ \t]*)Game_LowViolence[ \t]+csgo_lv[^\r\n]*(\r?\n)/m;
  if (!anchor.test(contents))
    throw new Error("Cannot locate the Steam search paths in gameinfo.gi.");
  return contents.replace(anchor, "$&$1Game\tcsgo/addons/metamod$2");
}

async function verifyInstallation(directory: string) {
  for (const path of installedFiles) {
    const info = await lstat(join(directory, path));
    if (!info.isFile() || !info.size) throw new Error("Invalid installed plugin file: " + path);
  }
  if (!metamodPath.test(await readFile(join(directory, gameinfo), "utf8"))) {
    throw new Error("Missing Metamod search path in the cloned gameinfo.gi.");
  }
}

async function installPlugins(
  lock: z.infer<typeof lockSchema>,
  workspace: string,
  game: string,
  localArchives?: string,
) {
  for (const archive of lock.archives) {
    const path = join(workspace, archive.file);
    let data: Buffer;
    if (localArchives) data = await readFile(join(localArchives, archive.file));
    else {
      const response = await fetch(archive.url, { signal: AbortSignal.timeout(90_000) });
      if (!response.ok)
        throw new Error("Plugin download failed: " + response.status + " " + archive.url);
      data = Buffer.from(await response.arrayBuffer());
    }
    if (digest(data) !== archive.sha256) throw new Error("Checksum mismatch for " + archive.file);
    await writeFile(path, data, { flag: "wx" });
    const extraction = await mkdtemp(join(workspace, "plugin-"));
    if (archive.file.endsWith(".zip")) {
      await execFile("unzip", ["-q", path, "-d", extraction]);
    } else {
      await execFile("tar", [
        "--extract",
        "--gzip",
        "--no-same-owner",
        "--no-same-permissions",
        "-f",
        path,
        "-C",
        extraction,
      ]);
    }
    await checkTree(extraction);
    const directories = await readdir(extraction);
    if (
      !directories.includes("addons") ||
      directories.some((name) => name !== "addons" && name !== "cfg")
    ) {
      throw new Error("Unexpected plugin archive layout: " + archive.file);
    }
    await execFile("cp", ["--archive", "--", extraction + "/.", join(game, "game/csgo")]);
  }
  const gameinfoPath = join(game, gameinfo);
  await writeFile(gameinfoPath, enableMetamod(await readFile(gameinfoPath, "utf8")));
  await verifyInstallation(game);
}

async function main() {
  const { values } = parseArgs({
    options: {
      source: { type: "string" },
      destination: { type: "string" },
      archives: { type: "string" },
      check: { type: "boolean" },
      "allow-full-copy": { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help) {
    console.log(
      "Usage: pnpm cs2:setup [--check] [--source <Steam game directory>] [--destination <builds directory>] [--archives <directory>] [--allow-full-copy]",
    );
    return;
  }
  if (process.platform !== "linux" || process.arch !== "x64") {
    throw new Error("The locked server plugins require Linux x64.");
  }
  const lockText = await readFile(
    new URL("../resources/plugins.lock.json", import.meta.url),
    "utf8",
  );
  const lock = lockSchema.parse(JSON.parse(lockText));
  const steam = await discoverSteam(values.source);
  const proposed = await canonicalDestination(resolve(values.destination ?? installRoot));
  if (
    [...steam.steamApps, steam.source].some(
      (path) => within(path, proposed) || within(proposed, path),
    )
  ) {
    throw new Error("The destination must be separate from Steam and its libraries.");
  }
  await mkdir(proposed, { recursive: true, mode: 0o700 });
  const destination = await realpath(proposed);
  if (destination !== proposed) throw new Error("The destination changed during setup.");
  const target = join(destination, steam.buildId + "-" + digest(lockText).slice(0, 12));
  const workspace = await mkdtemp(join(destination, ".setup-"));
  try {
    const sourceFs = await filesystem(steam.source);
    const destinationFs = await filesystem(workspace);
    console.log("Steam build " + steam.buildId + ": " + steam.source + " (" + sourceFs + ")");
    console.log("Destination: " + target + " (" + destinationFs + ")");
    let reflink = false;
    if (sourceFs === "btrfs" && destinationFs === "btrfs") {
      try {
        await execFile("cp", [
          "--reflink=always",
          "--",
          join(steam.source, probeFile),
          join(workspace, "probe.vpk"),
        ]);
        reflink = true;
      } catch (error) {
        console.error(
          "Reflink probe failed:",
          error instanceof Error ? error.message : String(error),
        );
      }
    }
    if (!reflink && !values["allow-full-copy"]) {
      throw new Error(
        "No usable Btrfs reflink. A full-size local copy requires explicit --allow-full-copy.",
      );
    }
    console.log(
      reflink
        ? "Copy mode: Btrfs reflink (verified)."
        : "Copy mode: explicitly authorized full copy.",
    );
    if (values.check) return;

    const receiptPath = ".fragstage-install.json";
    const manifestHash = digest(lockText);
    const receipt =
      JSON.stringify(
        {
          buildId: steam.buildId,
          manifestHash,
          reflink,
          plugins: lock.archives.flatMap((archive) => Object.entries(archive.versions)),
        },
        null,
        2,
      ) + "\n";
    const staging = join(workspace, "server");
    const publishLock = target + ".lock";
    await mkdir(publishLock, { mode: 0o700 });
    try {
      const existing = await lstat(target).catch((error: unknown) => {
        if (!missing(error)) throw error;
      });
      if (existing) {
        if (!existing.isDirectory()) throw new Error("The versioned target is not a directory.");
        const installed = JSON.parse(await readFile(join(target, receiptPath), "utf8"));
        if (installed.buildId !== steam.buildId || installed.manifestHash !== manifestHash) {
          throw new Error("The versioned target is not a matching Fragstage build.");
        }
        await verifyInstallation(target);
        await installLiveAliases(target, workspace);
        console.log("Updated the live alias plugin in: " + target);
        return;
      }
      await execFile("cp", [
        "--archive",
        reflink ? "--reflink=always" : "--reflink=never",
        "--",
        steam.source,
        staging,
      ]);
      await checkTree(staging);
      const afterCopy = await inspectSteamApp(steam.manifest, steam.source);
      if (afterCopy.buildId !== steam.buildId)
        throw new Error("Steam updated during copy. Run setup again.");
      await access(join(staging, "game/cs2.sh"), constants.X_OK);
      await installPlugins(lock, workspace, staging, values.archives);
      await installLiveAliases(staging, workspace);
      await writeFile(join(staging, receiptPath), receipt, { flag: "wx" });
      await rename(staging, target);
      console.log("Installed: " + target);
    } finally {
      await rmdir(publishLock);
    }
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});

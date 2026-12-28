import { constants } from "node:fs";
import { access, readFile, realpath, statfs } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, relative, resolve, sep } from "node:path";

export const gameLauncher = "game/cs2.sh";
const linuxBinary = "game/bin/linuxsteamrt64/cs2";
export const probeFile = "game/csgo/pak01_dir.vpk";

interface KeyValues {
  [key: string]: string | KeyValues | undefined;
}

// Steam generates text KeyValues documents with quoted keys and values.
export function parseKeyValues(input: string): KeyValues {
  const tokens = input.matchAll(/"((?:\\.|[^"\\])*)"|([{}])|\/\/[^\r\n]*|(\S+)/g);
  const root: KeyValues = Object.create(null);
  const stack = [root];
  let key: string | undefined;
  for (const [token, quoted, brace, invalid] of tokens) {
    if (invalid) {
      throw new Error("Invalid token in Steam KeyValues file.");
    }
    if (token.startsWith("//")) continue;
    const node = stack.at(-1)!;
    if (brace === "{" && key !== undefined) {
      const child: KeyValues = Object.create(null);
      node[key] = child;
      stack.push(child);
      key = undefined;
    } else if (brace === "}" && key === undefined && stack.length > 1) {
      stack.pop();
    } else if (quoted !== undefined) {
      const value = quoted.replace(/\\(["\\])/g, "$1");
      if (key === undefined) key = value;
      else {
        node[key] = value;
        key = undefined;
      }
    } else {
      throw new Error("Invalid nesting in Steam KeyValues file.");
    }
  }
  if (stack.length !== 1 || key !== undefined) throw new Error("Incomplete Steam KeyValues file.");
  return root;
}

async function steamFile(path: string) {
  return parseKeyValues(await readFile(path, "utf8"));
}

export async function inspectSteamApp(manifest: string, manualSource?: string) {
  const { AppState } = await steamFile(manifest);
  if (!AppState || typeof AppState === "string" || AppState.appid !== "730") {
    throw new Error("The Steam manifest is not for app 730.");
  }
  const { installdir, buildid, StateFlags } = AppState;
  if (StateFlags !== "4" || typeof buildid !== "string" || !/^[1-9]\d*$/.test(buildid)) {
    throw new Error("Steam app 730 must be fully installed and not updating.");
  }
  if (
    typeof installdir !== "string" ||
    !installdir ||
    basename(installdir) !== installdir ||
    installdir === "." ||
    installdir === ".."
  ) {
    throw new Error("The Steam manifest has an invalid install directory.");
  }
  const source = await realpath(join(dirname(manifest), "common", installdir));
  if (manualSource !== undefined && source !== (await realpath(manualSource))) {
    throw new Error("The specified path does not match app 730's Steam manifest.");
  }
  await access(join(source, gameLauncher), constants.X_OK);
  await access(join(source, linuxBinary), constants.X_OK);
  await access(join(source, probeFile), constants.R_OK);
  return { source, manifest, buildId: buildid };
}

export function within(parent: string, path: string) {
  const from = relative(parent, path);
  return from === "" || (from !== ".." && !from.startsWith(".." + sep) && !from.startsWith(sep));
}

export async function discoverSteam(manualSource?: string) {
  const home = homedir();
  const roots = [
    join(process.env.XDG_DATA_HOME || join(home, ".local/share"), "Steam"),
    join(home, ".steam/steam"),
    join(home, ".steam/root"),
    join(home, ".var/app/com.valvesoftware.Steam/.local/share/Steam"),
  ];
  const steamApps = new Set<string>();
  const manifests = new Set<string>();
  for (const root of roots) {
    const apps = join(root, "steamapps");
    const existing = await realpath(apps).catch(() => undefined);
    if (!existing) continue;
    steamApps.add(existing);
    try {
      const { libraryfolders } = await steamFile(join(existing, "libraryfolders.vdf"));
      if (libraryfolders && typeof libraryfolders !== "string") {
        for (const [index, library] of Object.entries(libraryfolders)) {
          if (!/^\d+$/.test(index)) continue;
          const path = typeof library === "string" ? library : library?.path;
          if (typeof path === "string") {
            const libraryApps = await realpath(join(path, "steamapps")).catch(() => undefined);
            if (libraryApps) steamApps.add(libraryApps);
          }
        }
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  if (manualSource) {
    const apps = dirname(dirname(await realpath(resolve(manualSource))));
    steamApps.add(apps);
    manifests.add(join(apps, "appmanifest_730.acf"));
  } else {
    for (const apps of steamApps) manifests.add(join(apps, "appmanifest_730.acf"));
  }
  const failures: string[] = [];
  for (const manifest of manifests) {
    try {
      return { ...(await inspectSteamApp(manifest, manualSource)), steamApps };
    } catch (error) {
      failures.push(String(error));
    }
  }
  throw new Error(
    "No fully installed native Linux CS2 (Steam app 730) found. " +
      "Use --source with its Steam steamapps/common install directory." +
      (failures.length ? "\n" + failures.join("\n") : ""),
  );
}

export async function filesystem(path: string) {
  const { type } = await statfs(path, { bigint: true });
  return type === 0x9123683en ? "btrfs" : "0x" + type.toString(16);
}

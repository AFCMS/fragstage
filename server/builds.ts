import { readFile, readdir, realpath } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { z } from "zod";

import { mapName } from "../scripts/match-config.ts";

const source = import.meta.url.endsWith(".ts");
const defaultBuildDirectory = fileURLToPath(
  new URL(source ? "../.fragstage/cs2/" : "../../.fragstage/cs2/", import.meta.url),
);
const receiptSchema = z.object({
  buildId: z.string().regex(/^[1-9]\d*$/),
  manifestHash: z.string().regex(/^[a-f0-9]{64}$/),
  reflink: z.boolean(),
  plugins: z.array(z.tuple([z.string(), z.string()])),
});

export const buildIdSchema = z.string().regex(/^[1-9]\d*-[\da-f]{12}$/);

function buildDirectory() {
  return process.env.FRAGSTAGE_CS2_DIR || defaultBuildDirectory;
}

export async function readBuild(id: string, directory = buildDirectory()) {
  buildIdSchema.parse(id);
  const root = await realpath(directory);
  const build = join(root, id);
  const game = join(build, "game");
  const csgo = join(game, "csgo");
  if ((await realpath(csgo)) !== csgo)
    throw new Error("The CS2 build must not use linked game directories.");
  const contents = await readFile(join(build, ".fragstage-install.json"), "utf8");
  const { buildId, manifestHash, reflink, plugins } = receiptSchema.parse(JSON.parse(contents));
  if (id !== buildId + "-" + manifestHash.slice(0, 12)) {
    throw new Error("The CS2 build ID does not match its installation receipt.");
  }
  const entries = await readdir(join(csgo, "maps"), { withFileTypes: true });
  const maps = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith(".vpk"))
    .map((entry) => entry.name.slice(0, -4))
    .filter((name) => !name.endsWith("_vanity") && mapName.safeParse(name).success)
    .sort();
  return { game, csgo, info: { id, buildId, reflink, plugins, maps } };
}

export async function listBuilds(directory = buildDirectory()) {
  const entries = await readdir(directory, { withFileTypes: true }).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return [];
      throw error;
    },
  );
  const builds = await Promise.all(
    entries
      .filter((entry) => entry.isDirectory() && buildIdSchema.safeParse(entry.name).success)
      .map(async (entry) => {
        try {
          return (await readBuild(entry.name, directory)).info;
        } catch {
          // A stale or incomplete directory is not an installed build.
          return undefined;
        }
      }),
  );
  return builds
    .filter((build) => build !== undefined)
    .toSorted((left, right) => right.buildId.localeCompare(left.buildId, "en", { numeric: true }));
}

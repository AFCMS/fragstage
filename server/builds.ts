import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { z } from "zod";

const source = import.meta.url.endsWith(".ts");
const defaultBuildDirectory = fileURLToPath(
  new URL(source ? "../.fragstage/cs2/" : "../../.fragstage/cs2/", import.meta.url),
);
const receiptSchema = z.object({
  buildId: z.string().regex(/^[1-9]\d*$/),
  reflink: z.boolean(),
  plugins: z.array(z.tuple([z.string(), z.string()])),
});

export async function listBuilds(
  directory = process.env.FRAGSTAGE_CS2_DIR || defaultBuildDirectory,
) {
  const entries = await readdir(directory, { withFileTypes: true }).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return [];
      throw error;
    },
  );
  const builds = await Promise.all(
    entries
      .filter((entry) => entry.isDirectory() && /^[1-9]\d*-[\da-f]{12}$/.test(entry.name))
      .map(async (entry) => {
        try {
          const contents = await readFile(
            join(directory, entry.name, ".fragstage-install.json"),
            "utf8",
          );
          const receipt = receiptSchema.parse(JSON.parse(contents));
          if (!entry.name.startsWith(receipt.buildId + "-")) return undefined;
          return { id: entry.name, ...receipt };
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

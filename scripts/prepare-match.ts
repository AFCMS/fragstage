import { readFile, realpath, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { parseArgs } from "node:util";

import { z } from "zod";

import { toMatchZyConfig } from "./match-config.ts";
import { within } from "./steam.ts";

async function main() {
  const { values } = parseArgs({
    options: {
      build: { type: "string" },
      input: { type: "string" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help) {
    console.log("Usage: pnpm cs2:match --build <provisioned directory> --input <match JSON>");
    return;
  }
  if (!values.build || !values.input) throw new Error("Both --build and --input are required.");
  const build = await realpath(values.build);
  const receipt = z
    .object({
      buildId: z.string().regex(/^[1-9]\d*$/),
      manifestHash: z.string().regex(/^[a-f0-9]{64}$/),
    })
    .parse(JSON.parse(await readFile(join(build, ".fragstage-install.json"), "utf8")));
  if (basename(build) !== receipt.buildId + "-" + receipt.manifestHash.slice(0, 12)) {
    throw new Error("The requested directory is not a versioned Fragstage installation.");
  }
  const csgo = await realpath(join(build, "game/csgo"));
  if (!within(build, csgo))
    throw new Error("The game's config directory escaped the isolated installation.");
  const config = toMatchZyConfig(JSON.parse(await readFile(values.input, "utf8")));
  const filename = "fragstage-match-" + config.matchid + ".json";
  await writeFile(join(csgo, filename), JSON.stringify(config, null, 2) + "\n", {
    flag: "wx",
    mode: 0o600,
  });
  console.log("Enter this command in the dedicated server console:\nmatchzy_loadmatch " + filename);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});

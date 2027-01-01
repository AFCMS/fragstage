import { z } from "zod";

const response = z.object({
  plugin_version: z.string(),
  gamestate: z.string(),
  matchid: z.number().int().nullable(),
  loaded_config_file: z.string().nullable(),
  team1: z.object({}).nullable(),
  team2: z.object({}).nullable(),
});

export function readMatchZyStatus(line: string) {
  if (!line.startsWith('{"plugin_version":')) return;
  try {
    const parsed = response.safeParse(JSON.parse(line));
    if (!parsed.success) return;
    const { gamestate, matchid, loaded_config_file, team1, team2 } = parsed.data;
    if (
      gamestate === "none" &&
      matchid === null &&
      loaded_config_file === null &&
      team1 === null &&
      team2 === null
    )
      return { state: "empty" as const };
    if (gamestate !== "none" && matchid !== null && loaded_config_file)
      return { state: "loaded" as const, id: matchid, path: loaded_config_file };
  } catch {
    // Console lines can be truncated or interleaved. Wait for another status reply.
  }
}

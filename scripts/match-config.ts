import { z } from "zod";

// MatchZy forwards display labels into engine commands and a quoted names file.
const label = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(
    /^[^"\\;\p{Cc}\p{Zl}\p{Zp}]+$/u,
    "Use display labels without quotes, backslashes, semicolons or control characters.",
  );
const team = z.strictObject({
  name: label,
  players: z
    .array(z.strictObject({ steamId: z.string().regex(/^\d{17}$/), alias: label }))
    .min(1)
    .max(5),
});

const match = z.strictObject({
  id: z.number().int().min(1).max(2_147_483_647),
  mode: z.enum(["wingman", "competitive"]),
  teams: z.tuple([team, team]),
  maps: z
    .array(
      z.strictObject({
        name: z.string().regex(/^de_[a-z0-9_]{1,45}$/),
        firstTeamSide: z.enum(["ct", "t"]),
      }),
    )
    .refine((maps) => [1, 3, 5].includes(maps.length), "Use one, three or five maps."),
});

export function toMatchZyConfig(input: unknown) {
  const {
    id,
    mode,
    teams: [first, second],
    maps,
  } = match.parse(input);
  const wingman = mode === "wingman";
  const size = first.players.length;
  if (size !== second.players.length || (wingman && size > 2)) {
    throw new Error(
      "Both teams need the same size, with a maximum of two players per Wingman team.",
    );
  }
  const players = [...first.players, ...second.players];
  if (new Set(players.map(({ steamId }) => steamId)).size !== players.length) {
    throw new Error("A Steam account cannot appear twice in the same match.");
  }
  const mapList = maps.map(({ name }) => name);
  if (new Set(mapList).size !== maps.length)
    throw new Error("Choose distinct maps for the series.");

  function roster(entry: z.infer<typeof team>) {
    return {
      name: entry.name,
      players: Object.fromEntries(entry.players.map(({ steamId, alias }) => [steamId, alias])),
    };
  }

  return {
    matchid: id,
    wingman,
    players_per_team: size,
    min_players_to_ready: size,
    num_maps: maps.length,
    maplist: mapList,
    map_sides: maps.map(({ firstTeamSide }) => "team1_" + firstTeamSide),
    skip_veto: true,
    clinch_series: true,
    team1: roster(first),
    team2: roster(second),
  };
}

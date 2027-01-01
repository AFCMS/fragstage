import { z } from "zod";

// MatchZy forwards display labels into engine commands and a quoted names file.
export const matchLabel = z
  .string()
  .trim()
  .min(1, "Enter a display name.")
  .max(64)
  .regex(
    /^[^"\\;\p{Cc}\p{Zl}\p{Zp}]+$/u,
    "Use display labels without quotes, backslashes, semicolons or control characters.",
  );
export const steamId64 = z.string().regex(/^\d{17}$/, "Enter a 17-digit SteamID64.");

const team = z.strictObject({
  name: matchLabel,
  players: z
    .array(
      z.strictObject({
        steamId: steamId64,
        alias: matchLabel,
      }),
    )
    .min(1)
    .max(5),
});

export const mapName = z
  .string()
  .regex(/^de_[a-z0-9_]{1,45}$/, "Enter a map name such as de_nuke.");

export const defaultRoundsToWin = { wingman: 9, competitive: 13 };
// The engine's regulation round limit is a signed 32-bit integer.
export const maxRoundsToWin = 2 ** 30;

export const matchSchema = z
  .strictObject({
    id: z.number().int().min(1).max(2_147_483_647),
    mode: z.enum(["wingman", "competitive"]),
    roundsToWin: z
      .number({ error: "Enter the number of rounds needed to win." })
      .int("Use a whole number of rounds.")
      .min(1, "Enter at least one round to win.")
      .max(maxRoundsToWin)
      .optional(),
    teams: z.tuple([team, team]),
    maps: z
      .array(
        z.strictObject({
          name: mapName,
          firstTeamSide: z.enum(["ct", "t"]),
        }),
      )
      .refine((maps) => [1, 3, 5].includes(maps.length), "Use one, three or five maps."),
  })
  .superRefine(({ mode, teams: [first, second], maps }, context) => {
    const size = first.players.length;
    if (size !== second.players.length || (mode === "wingman" && size > 2)) {
      context.addIssue({
        code: "custom",
        path: ["teams"],
        message: "Both teams need the same size, with a maximum of two players per Wingman team.",
      });
    }
    const players = [...first.players, ...second.players];
    if (new Set(players.map(({ steamId }) => steamId)).size !== players.length) {
      context.addIssue({
        code: "custom",
        path: ["teams"],
        message: "A Steam account cannot appear twice in the same match.",
      });
    }
    if (new Set(maps.map(({ name }) => name)).size !== maps.length) {
      context.addIssue({
        code: "custom",
        path: ["maps"],
        message: "Choose distinct maps for the series.",
      });
    }
  })
  .transform((match) => ({
    ...match,
    roundsToWin: match.roundsToWin ?? defaultRoundsToWin[match.mode],
  }));

export type MatchConfig = z.infer<typeof matchSchema>;

export function toMatchZyConfig(input: unknown) {
  const {
    id,
    mode,
    roundsToWin,
    teams: [first, second],
    maps,
  } = matchSchema.parse(input);
  const size = first.players.length;

  function roster(entry: z.infer<typeof team>) {
    return {
      name: entry.name,
      players: Object.fromEntries(entry.players.map(({ steamId, alias }) => [steamId, alias])),
    };
  }

  return {
    matchid: id,
    wingman: mode === "wingman",
    players_per_team: size,
    min_players_to_ready: size,
    num_maps: maps.length,
    maplist: maps.map(({ name }) => name),
    map_sides: maps.map(({ firstTeamSide }) => "team1_" + firstTeamSide),
    skip_veto: true,
    clinch_series: true,
    cvars: {
      matchzy_ready_mode: "1",
      // Clinch with a majority of regulation rounds. A tie still uses the normal overtime rules.
      mp_maxrounds: String(Math.max(1, 2 * (roundsToWin - 1))),
      mp_match_can_clinch: "1",
      ...(roundsToWin === 1 && { mp_halftime: "0" }),
    },
    team1: roster(first),
    team2: roster(second),
  };
}

import { expect, test } from "vitest";

import { toMatchZyConfig } from "./match-config.ts";

const duel = {
  id: 21,
  mode: "wingman",
  teams: [
    { name: "Alpha", players: [{ steamId: "76561202255233023", alias: "Alice" }] },
    { name: "Bravo", players: [{ steamId: "76561202255233022", alias: "Charlie" }] },
  ],
  maps: [{ name: "de_nuke", firstTeamSide: "ct" }],
};

test("generates one player's Steam ID and display alias per Wingman team", () => {
  const config = toMatchZyConfig(duel);
  expect(config).toMatchObject({
    wingman: true,
    players_per_team: 1,
    min_players_to_ready: 1,
    num_maps: 1,
    map_sides: ["team1_ct"],
    team1: { players: { "76561202255233023": "Alice" } },
    team2: { players: { "76561202255233022": "Charlie" } },
  });
});

test("rejects one Steam account assigned to both teams", () => {
  expect(() => toMatchZyConfig({ ...duel, teams: [duel.teams[0], duel.teams[0]] })).toThrow(
    "A Steam account cannot appear twice",
  );
});

test("rejects aliases that would break quoted engine values", () => {
  const invalid = structuredClone(duel);
  invalid.teams[0]!.players[0]!.alias = 'Alice"';
  expect(() => toMatchZyConfig(invalid)).toThrow("Use display labels without quotes");
});

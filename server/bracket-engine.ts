import type { Database } from "brackets-manager";
import { BracketsManager, helpers } from "brackets-manager";
import { InMemoryDatabase } from "brackets-memory-db";

import type {
  BracketMatch,
  BracketResult,
  GenerateBracket,
  TournamentBracket,
} from "../shared/tournament-bracket.ts";
import type { Tournament } from "../shared/tournament-roster.ts";

export interface SavedBracket {
  seeding: GenerateBracket["seeding"];
  bestOf: GenerateBracket["bestOf"];
  seedIds: string[];
  engine: Database;
}

export async function makeBracket(
  tournament: Tournament,
  setup: GenerateBracket,
): Promise<SavedBracket> {
  const participants = new Map(
    tournament.participants.map((participant) => [participant.id, participant]),
  );
  const entrants = setup.participantIds.map((id) => participants.get(id)!);
  if (setup.seeding === "random") {
    for (let index = entrants.length - 1; index > 0; index--) {
      const swap = Math.floor(Math.random() * (index + 1));
      [entrants[index], entrants[swap]] = [entrants[swap]!, entrants[index]!];
    }
  }
  const manager = new BracketsManager(new InMemoryDatabase());
  await manager.create.stage({
    name: "Single elimination",
    tournamentId: tournament.id,
    type: "single_elimination",
    seeding: entrants,
    settings: { size: 2 ** Math.ceil(Math.log2(entrants.length)), seedOrdering: ["inner_outer"] },
  });
  return {
    seeding: setup.seeding,
    bestOf: setup.bestOf,
    seedIds: entrants.map(({ id }) => id),
    engine: await manager.export(),
  };
}

export function bracketView(
  saved: SavedBracket,
  revision: number,
  gameIds: Map<number, number>,
): TournamentBracket {
  const { engine } = saved;
  const participants = new Map(
    engine.participant.map(({ id, name }) => [id, { id: String(id), name }]),
  );
  const rounds = engine.round.map((round) => ({
    number: round.number,
    matches: engine.match
      .filter((match) => match.round_id === round.id)
      .map((match): BracketMatch => {
        const { opponent1, opponent2 } = match;
        const first = participants.get(opponent1?.id ?? "") ?? null;
        const second = participants.get(opponent2?.id ?? "") ?? null;
        const winner =
          opponent1?.result === "win" ? first : opponent2?.result === "win" ? second : null;
        const state = helpers.hasBye(match)
          ? "bye"
          : winner
            ? "completed"
            : first && second
              ? "ready"
              : "waiting";
        const id = Number(match.id);
        return {
          id,
          gameId: gameIds.get(id)!,
          number: id + 1,
          state,
          players: [first, second],
          winner,
          scores:
            opponent1?.score !== undefined && opponent2?.score !== undefined
              ? [opponent1.score, opponent2.score]
              : null,
          canRecord: first !== null && second !== null && !helpers.isMatchUpdateLocked(match),
        };
      }),
  }));
  return {
    revision,
    bestOf: saved.bestOf,
    seeding: saved.seeding,
    seeds: saved.seedIds.map((id) => participants.get(id)!),
    rounds,
    champion: rounds.at(-1)?.matches[0]?.winner ?? null,
  };
}

export async function recordBracketResult(
  saved: SavedBracket,
  id: number,
  [first, second]: BracketResult["scores"],
) {
  const storage = new InMemoryDatabase();
  storage.setData(saved.engine);
  const manager = new BracketsManager(storage);
  await manager.update.match({
    id,
    opponent1: { score: first, result: first > second ? "win" : "loss" },
    opponent2: { score: second, result: second > first ? "win" : "loss" },
  });
  return { ...saved, engine: await manager.export() };
}

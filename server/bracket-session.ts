import { z } from "zod";

import type { MatchConfig } from "../scripts/match-config.ts";
import type { BracketResult } from "../shared/tournament-bracket.ts";
import { isSeriesScore } from "../shared/tournament-bracket.ts";
import { bracketView, recordBracketResult } from "./bracket-engine.ts";
import type { createTournamentStore } from "./tournament-store.ts";

export const pairingSchema = z.strictObject({
  tournamentId: z.number().int().positive(),
  matchId: z.number().int().nonnegative(),
});

export function bindBracketResult(
  store: ReturnType<typeof createTournamentStore>,
  pairing: z.infer<typeof pairingSchema>,
  config: MatchConfig,
) {
  function findPairing() {
    const record = store.readBracket(pairing.tournamentId);
    if (!record) return;
    const bracket = bracketView(record.saved, record.revision, record.gameIds);
    const match = bracket.rounds
      .flatMap(({ matches }) => matches)
      .find(({ id }) => id === pairing.matchId);
    if (
      match?.state !== "ready" ||
      match.gameId !== config.id ||
      config.mode !== "wingman" ||
      config.maps.length !== bracket.bestOf ||
      !config.teams.every(
        ({ players }, index) =>
          players.length === 1 && players[0]?.alias === match.players[index]?.name,
      )
    )
      return;
    return { record, match };
  }

  if (!findPairing()) return;
  return async (scores: BracketResult["scores"]) => {
    if (!isSeriesScore(scores, config.maps.length)) return false;
    // A result in a different pairing may have advanced the bracket while this one was playing.
    // Re-read before writing; never replace an organizer's existing result.
    for (let retry = 0; retry < 3; retry++) {
      const current = findPairing();
      if (!current) return false;
      const { record, match } = current;
      const saved = await recordBracketResult(record.saved, match.id, scores);
      if (store.updateBracket(pairing.tournamentId, record.revision, saved)) return true;
    }
    return false;
  };
}

import { useEffect, useState } from "react";

import type { TournamentBracket } from "../shared/tournament-bracket.ts";
import { api } from "./api.ts";

export const bracketApi = api.api.tournaments[":id"].bracket;

export function useBracket(tournamentId: number) {
  const [bracket, setBracket] = useState<TournamentBracket | null>();
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const request = new AbortController();
    async function load() {
      try {
        const response = await bracketApi.$get(
          { param: { id: String(tournamentId) } },
          { init: { signal: request.signal } },
        );
        if (!response.ok) throw new Error("Could not load the bracket.");
        const data = await response.json();
        if (!request.signal.aborted) setBracket(data.bracket);
      } catch {
        if (!request.signal.aborted) setFailed(true);
      }
    }
    void load();
    return () => request.abort();
  }, [tournamentId]);

  return { bracket, failed, setBracket };
}

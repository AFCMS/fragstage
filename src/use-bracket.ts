import { useEffect, useState } from "react";

import type { TournamentBracket } from "../shared/tournament-bracket.ts";
import { api } from "./api.ts";

export const bracketApi = api.api.tournaments[":id"].bracket;

export function useBracket(tournamentId: number, watch = false) {
  const [bracket, setBracket] = useState<TournamentBracket | null>();
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const request = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let loaded = false;
    async function load() {
      try {
        const response = await bracketApi.$get(
          { param: { id: String(tournamentId) } },
          { init: { signal: request.signal } },
        );
        if (!response.ok) throw new Error("Could not load the bracket.");
        const data = await response.json();
        if (!request.signal.aborted) {
          loaded = true;
          setFailed(false);
          setBracket((current) =>
            current && (!data.bracket || current.revision >= data.bracket.revision)
              ? current
              : data.bracket,
          );
        }
      } catch {
        if (!loaded && !request.signal.aborted) setFailed(true);
      } finally {
        if (watch && !request.signal.aborted)
          timer = setTimeout(() => {
            void load();
          }, 2_000);
      }
    }
    void load();
    return () => {
      request.abort();
      clearTimeout(timer);
    };
  }, [tournamentId, watch]);

  return { bracket, failed, setBracket };
}

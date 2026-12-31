import { useEffect, useState } from "react";

import type { Tournament } from "../shared/tournament-roster.ts";
import { api } from "./api.ts";

export function useTournaments() {
  const [tournaments, setTournaments] = useState<Tournament[]>();
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const request = new AbortController();
    async function load() {
      try {
        const response = await api.api.tournaments.$get(undefined, {
          init: { signal: request.signal },
        });
        if (!response.ok) throw new Error("Could not read the tournament rosters.");
        const data = await response.json();
        if (!request.signal.aborted) setTournaments(data.tournaments);
      } catch {
        if (!request.signal.aborted) setFailed(true);
      }
    }
    void load();
    return () => request.abort();
  }, []);

  function remember(tournament: Tournament) {
    setTournaments((current = []) =>
      current.some(({ id }) => id === tournament.id)
        ? current.map((item) => (item.id === tournament.id ? tournament : item))
        : [tournament, ...current],
    );
  }

  return { tournaments, failed, remember };
}

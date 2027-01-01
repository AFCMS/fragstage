import { useEffect, useState } from "react";

import type { SteamSettings } from "../shared/steam-accounts.ts";
import { api } from "./api.ts";

export const steamAccountsApi = api.api["steam-accounts"];

export function useSteamSettings() {
  const [settings, setSettings] = useState<SteamSettings>();
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const request = new AbortController();
    async function load() {
      try {
        const response = await steamAccountsApi.$get(undefined, {
          init: { signal: request.signal },
        });
        if (!response.ok) throw new Error("Could not read the Steam settings.");
        const data = await response.json();
        if (!request.signal.aborted) setSettings(data.settings);
      } catch {
        if (!request.signal.aborted) setFailed(true);
      }
    }
    void load();
    return () => request.abort();
  }, []);

  return { settings, failed };
}

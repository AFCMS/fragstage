import type { InferResponseType } from "hono/client";
import { useEffect, useState } from "react";

import { api } from "./api.ts";

export type BuildInfo = InferResponseType<typeof api.api.cs2.builds.$get>["builds"][number];

export function useBuilds() {
  const [builds, setBuilds] = useState<BuildInfo[]>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const request = new AbortController();
    async function load() {
      try {
        const response = await api.api.cs2.builds.$get(undefined, {
          init: { signal: request.signal },
        });
        if (!response.ok) throw new Error("Cannot read the server builds.");
        const data = await response.json();
        if (!request.signal.aborted) setBuilds(data.builds);
      } catch {
        if (!request.signal.aborted) setFailed(true);
      }
    }
    void load();
    return () => request.abort();
  }, []);
  return { builds, failed };
}

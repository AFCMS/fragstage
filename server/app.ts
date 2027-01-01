import { fileURLToPath } from "node:url";

import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { validator } from "hono/validator";
import { z } from "zod";

import { matchSchema } from "../scripts/match-config.ts";
import { bindBracketResult, pairingSchema } from "./bracket-session.ts";
import { buildIdSchema, listBuilds } from "./builds.ts";
import { createCs2Session, matchZyEventsPath, matchZyTokenHeader } from "./cs2-session.ts";
import { localOperator } from "./local-operator.ts";
import { createSteamAccountRoutes } from "./steam-account-routes.ts";
import { createTournamentRoutes } from "./tournament-routes.ts";
import { createTournamentStore } from "./tournament-store.ts";

const source = import.meta.url.endsWith(".ts");
const clientDirectory = fileURLToPath(
  new URL(source ? "../dist/client/" : "../client/", import.meta.url),
);

const startRequest = z.strictObject({
  buildId: buildIdSchema,
  match: matchSchema,
  pairing: pairingSchema.optional(),
});
const seriesEnd = z.object({
  matchid: z.number().int().positive(),
  winner: z.object({ team: z.enum(["team1", "team2", "none"]) }),
  team1_series_score: z.number().int().nonnegative(),
  team2_series_score: z.number().int().nonnegative(),
});
const eventKind = z.object({ event: z.string() });
const cancelRequest = z.strictObject({ key: z.uuid() });
const matchRequestLimit = 16 * 1024;
export const cs2Session = createCs2Session();
export const tournaments = createTournamentStore();

export function createApp(
  staticRoot = clientDirectory,
  getBuilds = listBuilds,
  session = createCs2Session(),
  rosterStore = createTournamentStore(),
) {
  const app = new Hono()
    .get("/api/health", (c) => c.json({ status: "ok" as const }))
    .get("/api/cs2/builds", async (c) => c.json({ builds: await getBuilds() }))
    .post(matchZyEventsPath, bodyLimit({ maxSize: 128 * 1024 }), async (c) => {
      const token = c.req.header(matchZyTokenHeader);
      if (!token || !session.acceptsEvents(token)) return c.body(null, 403);
      const event = await c.req.json().catch(() => null);
      const kind = eventKind.safeParse(event);
      if (!kind.success) return c.body(null, 400);
      if (kind.data.event !== "series_end") return c.body(null, 204);
      const parsed = seriesEnd.safeParse(event);
      if (!parsed.success) return c.body(null, 400);
      const { matchid, winner, team1_series_score, team2_series_score } = parsed.data;
      await session.reportResult(token, matchid, winner.team, [
        team1_series_score,
        team2_series_score,
      ]);
      return c.body(null, 204);
    })
    .use("/api/cs2/session", localOperator)
    .get("/api/cs2/session", (c) => c.json(session.status()))
    .post(
      "/api/cs2/session",
      bodyLimit({
        maxSize: matchRequestLimit,
        onError: (c) => c.json({ error: "Match JSON is too large." }, 413),
      }),
      validator("json", (input: z.input<typeof startRequest>, c) => {
        const parsed = startRequest.safeParse(input);
        if (!parsed.success)
          return c.json(
            { error: parsed.error.issues[0]?.message ?? "Invalid match configuration." },
            400,
          );
        return parsed.data;
      }),
      (c) => {
        const { buildId, match, pairing } = c.req.valid("json");
        const onResult = pairing && bindBracketResult(rosterStore, pairing, match);
        if (pairing && !onResult)
          return c.json(
            { error: "This pairing is no longer ready, or its players or series have changed." },
            409,
          );
        try {
          const error = session.start(buildId, match, onResult);
          if (error) return c.json({ error }, 409);
          return c.json(session.status(), 202);
        } catch {
          return c.json(
            { error: "Check the CS2 bind address and port in the Hono server environment." },
            500,
          );
        }
      },
    )
    .post(
      "/api/cs2/session/cancel",
      localOperator,
      bodyLimit({ maxSize: 1024 }),
      validator("json", (input: z.input<typeof cancelRequest>, c) => {
        const parsed = cancelRequest.safeParse(input);
        return parsed.success
          ? parsed.data
          : c.json({ error: "Select a confirmed match to cancel." }, 400);
      }),
      (c) => {
        const error = session.cancelMatch(c.req.valid("json").key);
        return error ? c.json({ error }, 409) : c.json(session.status(), 202);
      },
    )
    .delete("/api/cs2/session", (c) => c.json(session.stop()))
    .route("/api/steam-accounts", createSteamAccountRoutes(rosterStore))
    .route("/api/tournaments", createTournamentRoutes(rosterStore));

  app.all("/api", (c) => c.json({ error: "API route not found" }, 404));
  app.all("/api/*", (c) => c.json({ error: "API route not found" }, 404));
  app.use("*", serveStatic({ root: staticRoot }));
  const index = serveStatic({ root: staticRoot, path: "index.html" });
  app.get("*", async (c, next) => {
    if (
      !c.req.header("Accept")?.includes("text/html") ||
      c.req.path.startsWith("/assets/") ||
      c.req.path.split("/").some((segment) => segment.includes("."))
    ) {
      return c.notFound();
    }
    return (await index(c, next)) ?? c.res;
  });
  return app;
}

const app = createApp(clientDirectory, listBuilds, cs2Session, tournaments);
export type AppType = typeof app;
export default app;

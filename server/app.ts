import { fileURLToPath } from "node:url";

import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { validator } from "hono/validator";
import { z } from "zod";

import { matchSchema } from "../scripts/match-config.ts";
import { buildIdSchema, listBuilds } from "./builds.ts";
import { createCs2Session } from "./cs2-session.ts";
import { localOperator } from "./local-operator.ts";
import { createTournamentRoutes } from "./tournament-routes.ts";
import { createTournamentStore } from "./tournament-store.ts";

const source = import.meta.url.endsWith(".ts");
const clientDirectory = fileURLToPath(
  new URL(source ? "../dist/client/" : "../client/", import.meta.url),
);

const startRequest = z.strictObject({ buildId: buildIdSchema, match: matchSchema });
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
        try {
          const { buildId, match } = c.req.valid("json");
          if (!session.start(buildId, match))
            return c.json(
              { error: "A CS2 session is already active. Stop it before starting another match." },
              409,
            );
          return c.json(session.status(), 202);
        } catch {
          return c.json(
            { error: "Check the CS2 bind address and port in the Hono server environment." },
            500,
          );
        }
      },
    )
    .delete("/api/cs2/session", (c) => c.json(session.stop()))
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

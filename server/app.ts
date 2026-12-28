import { fileURLToPath } from "node:url";

import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";

import { listBuilds } from "./builds.ts";

const source = import.meta.url.endsWith(".ts");
const clientDirectory = fileURLToPath(
  new URL(source ? "../dist/client/" : "../client/", import.meta.url),
);

export function createApp(staticRoot = clientDirectory, getBuilds = listBuilds) {
  const app = new Hono()
    .get("/api/health", (c) => c.json({ status: "ok" as const }))
    .get("/api/cs2/builds", async (c) => c.json({ builds: await getBuilds() }));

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

const app = createApp();
export type AppType = typeof app;
export default app;

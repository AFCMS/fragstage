import { serve } from "@hono/node-server";

import app, { cs2Session, tournaments } from "./app.ts";

const server = serve(
  {
    fetch: app.fetch,
    port: 3000,
    hostname: "127.0.0.1",
  },
  (info) => {
    console.log(`Server is running on http://localhost:${info.port}`);
  },
);

function shutdown() {
  server.close(() => tournaments.close());
  void cs2Session.shutdown();
}

process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);

import { serve } from "@hono/node-server";

import app from "./app.ts";

serve(
  {
    fetch: app.fetch,
    port: 3000,
    hostname: "127.0.0.1",
  },
  (info) => {
    console.log(`Server is running on http://localhost:${info.port}`);
  },
);

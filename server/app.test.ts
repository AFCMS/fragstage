import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { createApp } from "./app.ts";

describe("Hono production routing", () => {
  let directory: string;
  let app: ReturnType<typeof createApp>;
  const headers = { Accept: "text/html" };

  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), "fragstage-static-"));
    await mkdir(join(directory, "assets"));
    await writeFile(join(directory, "index.html"), "<div>Fragstage client</div>");
    await writeFile(join(directory, "assets/main.js"), "export {};");
    app = createApp(directory, async () => []);
  });

  afterAll(async () => {
    if (directory) await rm(directory, { recursive: true, force: true });
  });

  test("serves the generated HTML for a direct overlay URL", async () => {
    const response = await app.request("/overlay/bracket", { headers });
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("Fragstage client");
  });

  test("serves a built asset and keeps missing assets as 404s", async () => {
    const response = await app.request("/assets/main.js");
    expect(await response.text()).toBe("export {};");
    expect((await app.request("/assets/missing.js", { headers })).status).toBe(404);
    expect((await app.request("/assets/missing", { headers })).status).toBe(404);
  });

  test("keeps API errors and non-navigation requests out of the SPA fallback", async () => {
    expect(await (await app.request("/api/cs2/builds")).json()).toEqual({ builds: [] });
    const unknownApi = await app.request("/api/missing", { headers });
    expect(unknownApi.status).toBe(404);
    expect(await unknownApi.json()).toEqual({ error: "API route not found" });
    expect((await app.request("/server")).status).toBe(404);
    expect((await app.request("/server", { method: "POST", headers })).status).toBe(404);
  });
});

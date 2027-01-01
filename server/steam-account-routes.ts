import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { validator } from "hono/validator";
import { z } from "zod";

import { steamSettingsSchema } from "../shared/steam-accounts.ts";
import { localOperator } from "./local-operator.ts";
import type { createTournamentStore } from "./tournament-store.ts";

const editSchema = z.strictObject({
  revision: z.number().int().positive(),
  settings: steamSettingsSchema,
});

export function createSteamAccountRoutes(store: ReturnType<typeof createTournamentStore>) {
  return new Hono()
    .use("*", localOperator)
    .get("/", (c) => c.json({ settings: store.readSteamSettings() }))
    .put(
      "/",
      bodyLimit({
        maxSize: 128 * 1024,
        onError: (c) => c.json({ error: "The Steam account list is too large." }, 413),
      }),
      validator("json", (input: z.input<typeof editSchema>, c) => {
        const parsed = editSchema.safeParse(input);
        return parsed.success
          ? parsed.data
          : c.json(
              { error: parsed.error.issues[0]?.message ?? "Check the Steam account fields." },
              400,
            );
      }),
      (c) => {
        const { revision, settings } = c.req.valid("json");
        const saved = store.saveSteamSettings(revision, settings);
        if (saved) return c.json({ settings: saved });
        return c.json(
          { error: "These Steam settings changed elsewhere. Reload before saving." },
          409,
        );
      },
    );
}

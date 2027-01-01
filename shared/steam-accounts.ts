import { z } from "zod";

import { steamId64 } from "../scripts/match-config.ts";

export const steamAccountSchema = z.strictObject({
  id: z.uuid(),
  name: z.string().trim().min(1, "Enter a label for each Steam account.").max(80),
  steamId: steamId64,
});

export const steamSettingsSchema = z
  .strictObject({
    accounts: z.array(steamAccountSchema),
    defaults: z.tuple([z.uuid().nullable(), z.uuid().nullable()]),
  })
  .superRefine(({ accounts, defaults: [first, second] }, context) => {
    const ids = new Set(accounts.map(({ id }) => id));
    if (
      ids.size !== accounts.length ||
      new Set(accounts.map(({ steamId }) => steamId)).size !== accounts.length
    ) {
      context.addIssue({
        code: "custom",
        path: ["accounts"],
        message: "Register each Steam account only once.",
      });
    }
    if ((first && !ids.has(first)) || (second && !ids.has(second)) || (first && first === second)) {
      context.addIssue({
        code: "custom",
        path: ["defaults"],
        message: "Choose a different registered account for each station.",
      });
    }
  });

export type SteamAccount = z.infer<typeof steamAccountSchema>;
export type SteamSettingsDraft = z.infer<typeof steamSettingsSchema>;
export type SteamSettings = SteamSettingsDraft & { revision: number };

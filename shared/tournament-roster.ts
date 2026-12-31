import { z } from "zod";

import { matchLabel, steamId64 } from "../scripts/match-config.ts";

const rosterName = z.string().trim().min(1, "Enter a name.").max(80);

export const rosterSchema = z
  .strictObject({
    name: rosterName,
    participants: z.array(z.strictObject({ id: z.uuid(), name: matchLabel })).max(128),
    accounts: z
      .array(z.strictObject({ id: z.uuid(), name: rosterName, steamId: steamId64 }))
      .max(128),
  })
  .superRefine(({ participants, accounts }, context) => {
    if (new Set(participants.map(({ name }) => name.toLowerCase())).size !== participants.length) {
      context.addIssue({
        code: "custom",
        path: ["participants"],
        message: "Give each participant a different display name.",
      });
    }
    if (new Set(accounts.map(({ steamId }) => steamId)).size !== accounts.length) {
      context.addIssue({
        code: "custom",
        path: ["accounts"],
        message: "Register each Steam account only once.",
      });
    }
    const entries = [...participants, ...accounts];
    if (new Set(entries.map(({ id }) => id)).size !== entries.length) {
      context.addIssue({
        code: "custom",
        path: [],
        message: "Roster entries must have unique IDs.",
      });
    }
  });

export type RosterDraft = z.infer<typeof rosterSchema>;
export type Tournament = RosterDraft & { id: number; revision: number };

import { z } from "zod";

import { matchLabel } from "../scripts/match-config.ts";

const rosterName = z.string().trim().min(1, "Enter a name.").max(80);

export const rosterSchema = z
  .strictObject({
    name: rosterName,
    participants: z.array(z.strictObject({ id: z.uuid(), name: matchLabel })).max(128),
  })
  .superRefine(({ participants }, context) => {
    if (new Set(participants.map(({ name }) => name.toLowerCase())).size !== participants.length) {
      context.addIssue({
        code: "custom",
        path: ["participants"],
        message: "Give each participant a different display name.",
      });
    }
    if (new Set(participants.map(({ id }) => id)).size !== participants.length) {
      context.addIssue({
        code: "custom",
        path: [],
        message: "Roster entries must have unique IDs.",
      });
    }
  });

export type RosterDraft = z.infer<typeof rosterSchema>;
export type Tournament = RosterDraft & {
  id: number;
  revision: number;
  participantsLocked: boolean;
};

import { z } from "zod";

import type { Tournament } from "./tournament-roster.ts";

export const bestOfSchema = z.union([z.literal(1), z.literal(3), z.literal(5)]);
export const generateBracketSchema = z.strictObject({
  rosterRevision: z.number().int().positive(),
  participantIds: z.array(z.uuid()).min(2).max(128),
  seeding: z.enum(["manual", "random"]),
  bestOf: bestOfSchema,
});
export const bracketResultSchema = z.strictObject({
  revision: z.number().int().positive(),
  scores: z.tuple([z.number().int().min(0).max(3), z.number().int().min(0).max(3)]),
});

export type GenerateBracket = z.infer<typeof generateBracketSchema>;
export type BracketResult = z.infer<typeof bracketResultSchema>;

export function isSeriesScore(scores: BracketResult["scores"], bestOf: number) {
  const target = Math.floor(bestOf / 2) + 1;
  return Math.max(...scores) === target && Math.min(...scores) < target;
}

type Entrant = Tournament["participants"][number];

export interface BracketMatch {
  id: number;
  gameId: number;
  number: number;
  players: [Entrant | null, Entrant | null];
  state: "bye" | "waiting" | "ready" | "completed";
  winner: Entrant | null;
  scores: BracketResult["scores"] | null;
  canRecord: boolean;
}

export interface TournamentBracket {
  revision: number;
  bestOf: GenerateBracket["bestOf"];
  seeding: GenerateBracket["seeding"];
  seeds: Entrant[];
  rounds: { number: number; matches: BracketMatch[] }[];
  champion: Entrant | null;
}

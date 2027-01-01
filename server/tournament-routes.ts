import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { validator } from "hono/validator";
import { z } from "zod";

import type { BracketResult, GenerateBracket } from "../shared/tournament-bracket.ts";
import {
  bracketResultSchema,
  generateBracketSchema,
  isSeriesScore,
} from "../shared/tournament-bracket.ts";
import type { RosterDraft } from "../shared/tournament-roster.ts";
import { rosterSchema } from "../shared/tournament-roster.ts";
import { bracketView, makeBracket, recordBracketResult } from "./bracket-engine.ts";
import { localOperator } from "./local-operator.ts";
import type { createTournamentStore } from "./tournament-store.ts";

const editSchema = z.strictObject({ revision: z.number().int().positive(), roster: rosterSchema });
const rosterLimit = bodyLimit({
  maxSize: 128 * 1024,
  onError: (c) => c.json({ error: "This tournament roster is too large." }, 413),
});

export function createTournamentRoutes(store: ReturnType<typeof createTournamentStore>) {
  return new Hono()
    .use("*", localOperator)
    .get("/", (c) => c.json({ tournaments: store.list() }))
    .post(
      "/",
      rosterLimit,
      validator("json", (input: RosterDraft, c) => {
        const parsed = rosterSchema.safeParse(input);
        return parsed.success
          ? parsed.data
          : c.json({ error: parsed.error.issues[0]?.message }, 400);
      }),
      (c) => c.json({ tournament: store.create(c.req.valid("json")) }, 201),
    )
    .post("/:id/duplicate", (c) => {
      const id = Number(c.req.param("id"));
      const tournament = Number.isSafeInteger(id) && id > 0 ? store.duplicate(id) : undefined;
      return tournament
        ? c.json({ tournament }, 201)
        : c.json({ error: "Tournament not found." }, 404);
    })
    .put(
      "/:id",
      rosterLimit,
      validator("json", (input: z.input<typeof editSchema>, c) => {
        const parsed = editSchema.safeParse(input);
        return parsed.success
          ? parsed.data
          : c.json({ error: parsed.error.issues[0]?.message }, 400);
      }),
      (c) => {
        const id = Number(c.req.param("id"));
        if (!Number.isSafeInteger(id) || id < 1)
          return c.json({ error: "Tournament not found." }, 404);
        const { revision, roster } = c.req.valid("json");
        const result = store.update(id, revision, roster);
        if (result.status === "saved") return c.json({ tournament: result.tournament });
        if (result.status === "locked")
          return c.json(
            {
              error:
                "Participants are locked after bracket generation. Duplicate the tournament to change the lineup.",
              tournament: result.tournament,
            },
            409,
          );
        if (result.status === "conflict") {
          return c.json(
            {
              error:
                "This roster changed elsewhere. Copy any unsaved edits you want to keep, then reload the page.",
            },
            409,
          );
        }
        return c.json({ error: "Tournament not found." }, 404);
      },
    )
    .get("/:id/bracket", (c) => {
      const id = Number(c.req.param("id"));
      if (!Number.isSafeInteger(id) || id < 1 || !store.get(id))
        return c.json({ error: "Tournament not found." }, 404);
      const record = store.readBracket(id);
      return c.json({
        bracket: record ? bracketView(record.saved, record.revision, record.gameIds) : null,
      });
    })
    .post(
      "/:id/bracket",
      rosterLimit,
      validator("json", (input: GenerateBracket, c) => {
        const parsed = generateBracketSchema.safeParse(input);
        return parsed.success
          ? parsed.data
          : c.json({ error: "Choose at least two participants and a valid series format." }, 400);
      }),
      async (c) => {
        const id = Number(c.req.param("id"));
        const tournament = Number.isSafeInteger(id) && id > 0 ? store.get(id) : undefined;
        if (!tournament) return c.json({ error: "Tournament not found." }, 404);
        const setup = c.req.valid("json");
        const generationConflict = {
          error: "The roster changed or a bracket already exists. Reload before generating.",
        };
        if (tournament.revision !== setup.rosterRevision || store.readBracket(id))
          return c.json(generationConflict, 409);

        const ids = new Set(setup.participantIds);
        if (
          ids.size !== setup.participantIds.length ||
          ids.size !== tournament.participants.length ||
          tournament.participants.some((entrant) => !ids.has(entrant.id))
        ) {
          return c.json({ error: "Seed each saved participant exactly once." }, 400);
        }

        const saved = await makeBracket(tournament, setup);
        if (!store.createBracket(id, tournament.revision, saved))
          return c.json(generationConflict, 409);
        const record = store.readBracket(id)!;
        return c.json({ bracket: bracketView(record.saved, record.revision, record.gameIds) }, 201);
      },
    )
    .put(
      "/:id/bracket/matches/:matchId",
      rosterLimit,
      validator("json", (input: BracketResult, c) => {
        const parsed = bracketResultSchema.safeParse(input);
        return parsed.success ? parsed.data : c.json({ error: "Enter two whole map scores." }, 400);
      }),
      async (c) => {
        const id = Number(c.req.param("id"));
        const record = Number.isSafeInteger(id) && id > 0 ? store.readBracket(id) : null;
        if (!record) return c.json({ error: "Bracket not found." }, 404);
        const { revision, scores } = c.req.valid("json");
        const scoreConflict = {
          error: "This bracket changed elsewhere. Reload before saving the score.",
        };
        if (record.revision !== revision) return c.json(scoreConflict, 409);
        const matchId = Number(c.req.param("matchId"));
        const bracket = bracketView(record.saved, revision, record.gameIds);
        const match = bracket.rounds
          .flatMap(({ matches }) => matches)
          .find(({ id }) => id === matchId);
        if (!match) return c.json({ error: "Bracket match not found." }, 404);
        if (!match.canRecord)
          return c.json({ error: "This match is not ready or its result is locked." }, 409);
        const target = Math.floor(bracket.bestOf / 2) + 1;
        if (!isSeriesScore(scores, bracket.bestOf))
          return c.json(
            { error: `Enter a series result with one player reaching ${target} map wins.` },
            400,
          );

        const saved = await recordBracketResult(record.saved, matchId, scores);
        if (!store.updateBracket(id, revision, saved)) return c.json(scoreConflict, 409);
        return c.json({ bracket: bracketView(saved, revision + 1, record.gameIds) });
      },
    );
}

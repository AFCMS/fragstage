import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

import { rosterSchema } from "../shared/tournament-roster.ts";
import type { RosterDraft, Tournament } from "../shared/tournament-roster.ts";
import type { SavedBracket } from "./bracket-engine.ts";

const source = import.meta.url.endsWith(".ts");
const defaultDatabase = fileURLToPath(
  new URL(
    source ? "../.fragstage/tournaments.sqlite3" : "../../.fragstage/tournaments.sqlite3",
    import.meta.url,
  ),
);

export function createTournamentStore(
  path = process.env.FRAGSTAGE_TOURNAMENT_DB || defaultDatabase,
) {
  let connection: DatabaseSync | undefined;

  function database() {
    if (connection) return connection;
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    const opened = new DatabaseSync(path, { timeout: 1_000 });
    try {
      // The roster is one editable aggregate. Save the document and its revision atomically.
      opened.exec(`
        CREATE TABLE IF NOT EXISTS tournaments (id INTEGER PRIMARY KEY, revision INTEGER NOT NULL, roster TEXT NOT NULL) STRICT;
        CREATE TABLE IF NOT EXISTS tournament_brackets (
          tournament_id INTEGER PRIMARY KEY REFERENCES tournaments(id),
          revision INTEGER NOT NULL,
          snapshot TEXT NOT NULL
        ) STRICT;
        CREATE TABLE IF NOT EXISTS bracket_games (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          tournament_id INTEGER NOT NULL REFERENCES tournament_brackets(tournament_id),
          node_id INTEGER NOT NULL,
          UNIQUE (tournament_id, node_id)
        ) STRICT;
      `);
    } catch (error) {
      opened.close();
      throw error;
    }
    connection = opened;
    return connection;
  }

  function readTournament(row: Record<string, unknown>): Tournament {
    return {
      ...rosterSchema.parse(JSON.parse(String(row.roster))),
      id: Number(row.id),
      revision: Number(row.revision),
    };
  }

  return {
    list(): Tournament[] {
      return database()
        .prepare("SELECT id, revision, roster FROM tournaments ORDER BY id DESC")
        .all()
        .map(readTournament);
    },
    get(id: number) {
      const row = database()
        .prepare("SELECT id, revision, roster FROM tournaments WHERE id = ?")
        .get(id);
      return row && readTournament(row);
    },
    create(roster: RosterDraft): Tournament {
      const { lastInsertRowid } = database()
        .prepare("INSERT INTO tournaments (revision, roster) VALUES (1, ?)")
        .run(JSON.stringify(roster));
      return { ...roster, id: Number(lastInsertRowid), revision: 1 };
    },
    update(id: number, revision: number, roster: RosterDraft) {
      const db = database();
      const { changes } = db
        .prepare(
          "UPDATE tournaments SET roster = ?, revision = revision + 1 WHERE id = ? AND revision = ?",
        )
        .run(JSON.stringify(roster), id, revision);
      if (changes)
        return { status: "saved" as const, tournament: { ...roster, id, revision: revision + 1 } };
      return {
        status: db.prepare("SELECT id FROM tournaments WHERE id = ?").get(id)
          ? ("conflict" as const)
          : ("missing" as const),
      };
    },
    readBracket(tournamentId: number) {
      const db = database();
      const row = db
        .prepare("SELECT revision, snapshot FROM tournament_brackets WHERE tournament_id = ?")
        .get(tournamentId);
      if (!row) return null;
      const games = db
        .prepare("SELECT id, node_id FROM bracket_games WHERE tournament_id = ?")
        .all(tournamentId);
      // Keep bracket game IDs separate from the small IDs used by the manual match editor.
      const gameIds = new Map(
        games.map(({ id, node_id }) => [Number(node_id), 1_000_000 + Number(id)]),
      );
      return {
        revision: Number(row.revision),
        saved: JSON.parse(String(row.snapshot)) as SavedBracket,
        gameIds,
      };
    },
    createBracket(tournamentId: number, rosterRevision: number, saved: SavedBracket) {
      const db = database();
      db.exec("BEGIN IMMEDIATE");
      try {
        const { changes } = db
          .prepare(`
          INSERT INTO tournament_brackets (tournament_id, revision, snapshot)
            SELECT id, 1, ? FROM tournaments WHERE id = ? AND revision = ?
            ON CONFLICT (tournament_id) DO NOTHING
        `)
          .run(JSON.stringify(saved), tournamentId, rosterRevision);
        if (changes) {
          const insertGame = db.prepare(
            "INSERT INTO bracket_games (tournament_id, node_id) VALUES (?, ?)",
          );
          for (const match of saved.engine.match) insertGame.run(tournamentId, match.id);
        }
        db.exec("COMMIT");
        return changes !== 0;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
    updateBracket(tournamentId: number, revision: number, saved: SavedBracket) {
      return (
        database()
          .prepare(`
        UPDATE tournament_brackets SET revision = revision + 1, snapshot = ?
          WHERE tournament_id = ? AND revision = ?
      `)
          .run(JSON.stringify(saved), tournamentId, revision).changes !== 0
      );
    },
    close() {
      connection?.close();
      connection = undefined;
    },
  };
}

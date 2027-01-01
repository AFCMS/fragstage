import { randomUUID } from "node:crypto";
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
const tournamentColumns = `id, revision, roster,
  EXISTS (SELECT 1 FROM tournament_brackets WHERE tournament_id = tournaments.id) AS participants_locked`;

function importSteamAccounts(db: DatabaseSync) {
  if (db.prepare("SELECT id FROM steam_settings WHERE id = 1").get()) return;

  const accounts = new Map<string, SteamAccount>();
  for (const { roster } of db
    .prepare("SELECT roster FROM tournaments ORDER BY id DESC")
    .iterate()) {
    const saved = JSON.parse(String(roster)) as { accounts?: unknown[] };
    for (const entry of saved.accounts ?? []) {
      const { success, data } = steamAccountSchema.safeParse(entry);
      if (success && !accounts.has(data.steamId))
        accounts.set(data.steamId, { ...data, id: randomUUID() });
    }
  }
  const settings: SteamSettingsDraft = { accounts: [...accounts.values()], defaults: [null, null] };
  db.prepare("INSERT OR IGNORE INTO steam_settings (id, revision, settings) VALUES (1, 1, ?)").run(
    JSON.stringify(settings),
  );
}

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
        CREATE TABLE IF NOT EXISTS steam_settings (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          revision INTEGER NOT NULL,
          settings TEXT NOT NULL
        ) STRICT;
      `);
      importSteamAccounts(opened);
    } catch (error) {
      opened.close();
      throw error;
    }
    connection = opened;
    return connection;
  }

  function readTournament(row: Record<string, unknown>): Tournament {
    const { name, participants } = JSON.parse(String(row.roster)) as RosterDraft;
    return {
      ...rosterSchema.parse({ name, participants }),
      id: Number(row.id),
      revision: Number(row.revision),
      participantsLocked: Boolean(row.participants_locked),
    };
  }

  function get(id: number) {
    const row = database()
      .prepare(`SELECT ${tournamentColumns} FROM tournaments WHERE id = ?`)
      .get(id);
    return row && readTournament(row);
  }

  function create(roster: RosterDraft): Tournament {
    const { lastInsertRowid } = database()
      .prepare("INSERT INTO tournaments (revision, roster) VALUES (1, ?)")
      .run(JSON.stringify(roster));
    return { ...roster, id: Number(lastInsertRowid), revision: 1, participantsLocked: false };
  }

  return {
    list(): Tournament[] {
      return database()
        .prepare(`SELECT ${tournamentColumns} FROM tournaments ORDER BY id DESC`)
        .all()
        .map(readTournament);
    },
    get,
    create,
    duplicate(id: number) {
      const tournament = get(id);
      if (!tournament) return;
      const suffix = " (copy)";
      return create({
        name: tournament.name.slice(0, 80 - suffix.length).trimEnd() + suffix,
        participants: tournament.participants,
      });
    },
    update(id: number, revision: number, roster: RosterDraft) {
      const current = get(id);
      if (!current) return { status: "missing" as const };
      if (current.revision !== revision) return { status: "conflict" as const };
      const participantsChanged =
        JSON.stringify(roster.participants) !== JSON.stringify(current.participants);
      // Generation can happen between the read and the write without changing the roster revision.
      const row = database()
        .prepare(`
          UPDATE tournaments SET roster = ?, revision = revision + 1
          WHERE id = ? AND revision = ? AND (
            ? = 0 OR NOT EXISTS (SELECT 1 FROM tournament_brackets WHERE tournament_id = ?)
          )
          RETURNING ${tournamentColumns}
        `)
        .get(JSON.stringify(roster), id, revision, Number(participantsChanged), id);
      if (row) return { status: "saved" as const, tournament: readTournament(row) };
      const latest = get(id);
      if (participantsChanged && latest?.participantsLocked)
        return { status: "locked" as const, tournament: latest };
      return { status: "conflict" as const };
    },
    readSteamSettings(): SteamSettings {
      const row = database()
        .prepare("SELECT revision, settings FROM steam_settings WHERE id = 1")
        .get()!;
      return {
        ...steamSettingsSchema.parse(JSON.parse(String(row.settings))),
        revision: Number(row.revision),
      };
    },
    saveSteamSettings(revision: number, settings: SteamSettingsDraft): SteamSettings | undefined {
      const { changes } = database()
        .prepare(
          "UPDATE steam_settings SET settings = ?, revision = revision + 1 WHERE id = 1 AND revision = ?",
        )
        .run(JSON.stringify(settings), revision);
      if (changes) return { ...settings, revision: revision + 1 };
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
import type { SteamAccount, SteamSettings, SteamSettingsDraft } from "../shared/steam-accounts.ts";
import { steamAccountSchema, steamSettingsSchema } from "../shared/steam-accounts.ts";

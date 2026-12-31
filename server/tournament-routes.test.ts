import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, expect, test } from "vitest";

import type { GenerateBracket, TournamentBracket } from "../shared/tournament-bracket.ts";
import { createApp } from "./app.ts";
import { createTournamentStore } from "./tournament-store.ts";

const origin = "http://localhost:5173";
const endpoint = origin + "/api/tournaments";
const roster = {
  name: "Family cup",
  participants: [
    { id: "00000000-0000-4000-8000-000000000001", name: "Alex" },
    { id: "00000000-0000-4000-8000-000000000002", name: "Morgan" },
    { id: "00000000-0000-4000-8000-000000000003", name: "Sam" },
  ],
  accounts: [
    { id: "00000000-0000-4000-8000-000000000004", name: "Room 1", steamId: "76561202255233023" },
    { id: "00000000-0000-4000-8000-000000000005", name: "Room 2", steamId: "76561202255233022" },
  ],
};

let directory: string;
let store: ReturnType<typeof createTournamentStore>;
let app: ReturnType<typeof createApp>;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "fragstage-roster-"));
  store = createTournamentStore(join(directory, "tournaments.sqlite3"));
  app = createApp(directory, undefined, undefined, store);
});

afterEach(async () => {
  store.close();
  await rm(directory, { force: true, recursive: true });
});

function write(method: "POST" | "PUT", url: string, value: unknown, from = origin) {
  return app.request(url, {
    method,
    headers: { Origin: from, "Content-Type": "application/json" },
    body: JSON.stringify(value),
  });
}

test("saves all participants separately from accounts across database restarts", async () => {
  const created = await write("POST", endpoint, roster);
  expect(created.status).toBe(201);
  store.close();
  store = createTournamentStore(join(directory, "tournaments.sqlite3"));
  app = createApp(directory, undefined, undefined, store);
  const listed = await app.request(endpoint);
  expect(await listed.json()).toEqual({ tournaments: [{ ...roster, id: 1, revision: 1 }] });
});

test("updates one roster without overwriting a concurrent edit or another tournament", async () => {
  expect((await write("POST", endpoint, roster)).status).toBe(201);
  expect((await write("POST", endpoint, { ...roster, name: "Next cup" })).status).toBe(201);
  const edit = {
    revision: 1,
    roster: { ...roster, participants: roster.participants.slice(0, 2) },
  };
  expect((await write("PUT", endpoint + "/1", edit)).status).toBe(200);
  expect((await write("PUT", endpoint + "/1", edit)).status).toBe(409);
  expect(store.list()).toEqual([
    { ...roster, name: "Next cup", id: 2, revision: 1 },
    { ...edit.roster, id: 1, revision: 2 },
  ]);
});

test("rejects duplicate Steam accounts and non-local roster access", async () => {
  expect((await write("POST", endpoint, roster, "https://example.test")).status).toBe(403);
  expect((await app.request("https://example.test/api/tournaments")).status).toBe(403);
  const duplicate = { ...roster.accounts[0]!, id: "00000000-0000-4000-8000-000000000006" };
  expect(
    (await write("POST", endpoint, { ...roster, accounts: [...roster.accounts, duplicate] }))
      .status,
  ).toBe(400);
  expect(store.list()).toEqual([]);
});

const bracketUrl = endpoint + "/1/bracket";

async function seedBracket(count: number, seeding: GenerateBracket["seeding"] = "manual") {
  const participants = Array.from({ length: count }, (_, index) => ({
    id: "00000000-0000-4000-8000-" + String(index + 100).padStart(12, "0"),
    name: "Player " + (index + 1),
  }));
  const draft = { ...roster, participants };
  expect((await write("POST", endpoint, draft)).status).toBe(201);
  const setup = {
    rosterRevision: 1,
    participantIds: participants.map(({ id }) => id),
    seeding,
    bestOf: 3,
  };
  return { draft, setup };
}

test.each([2, 9, 10])("seeds %i entrants with the required number of byes", async (count) => {
  const { draft, setup } = await seedBracket(count);
  expect(await (await app.request(bracketUrl)).json()).toEqual({ bracket: null });
  const response = await write("POST", bracketUrl, setup);
  expect(response.status).toBe(201);
  const { bracket } = (await response.json()) as { bracket: TournamentBracket };
  expect(bracket.seeds).toEqual(draft.participants);
  const firstRound = bracket.rounds[0]!.matches;
  const byes = firstRound.filter(({ state }) => state === "bye");
  expect(byes).toHaveLength(firstRound.length * 2 - count);
  expect(new Set(byes.flatMap(({ players }) => players.filter(Boolean)))).toEqual(
    new Set(draft.participants.slice(0, byes.length)),
  );
  expect(firstRound.every((match) => match.canRecord === (match.state === "ready"))).toBe(true);
  expect((await write("POST", bracketUrl, setup)).status).toBe(409);
});

test("validates the roster revision and persists the randomized seed order independently", async () => {
  const { draft, setup } = await seedBracket(9, "random");
  expect((await write("PUT", endpoint + "/1", { revision: 1, roster: draft })).status).toBe(200);
  expect((await write("POST", bracketUrl, setup)).status).toBe(409);
  const revised = { ...setup, rosterRevision: 2 };
  expect(
    (
      await write("POST", bracketUrl, {
        ...revised,
        participantIds: Array(9).fill(setup.participantIds[0]),
      })
    ).status,
  ).toBe(400);
  const response = await write("POST", bracketUrl, revised);
  expect(response.status).toBe(201);
  const result = (await response.json()) as { bracket: TournamentBracket };
  expect(new Set(result.bracket.seeds)).toEqual(new Set(draft.participants));
  expect((await write("POST", endpoint, draft)).status).toBe(201);
  expect(await (await app.request(endpoint + "/2/bracket")).json()).toEqual({ bracket: null });
  store.close();
  store = createTournamentStore(join(directory, "tournaments.sqlite3"));
  app = createApp(directory, undefined, undefined, store);
  expect(await (await app.request(bracketUrl)).json()).toEqual(result);
});

test("advances the winner, allows corrections before downstream play, and saves the champion", async () => {
  const { setup } = await seedBracket(4);
  const { bracket } = (await (await write("POST", bracketUrl, setup)).json()) as {
    bracket: TournamentBracket;
  };
  const [first, second] = bracket.rounds[0]!.matches;
  const final = bracket.rounds[1]!.matches[0]!;
  const resultUrl = (id: number) => bracketUrl + "/matches/" + id;
  const score = (id: number, revision: number, scores: [number, number]) =>
    write("PUT", resultUrl(id), { revision, scores });
  expect((await score(final.id, 1, [2, 0])).status).toBe(409);
  expect((await score(first!.id, 1, [2, 2])).status).toBe(400);
  expect((await score(first!.id, 1, [3, 0])).status).toBe(400);
  expect((await score(first!.id, 1, [2, 1])).status).toBe(200);
  expect((await score(second!.id, 1, [2, 1])).status).toBe(409);
  expect((await score(first!.id, 2, [0, 2])).status).toBe(200);
  const semifinal = await score(second!.id, 3, [2, 1]);
  expect(semifinal.status).toBe(200);
  const updated = (await semifinal.json()) as { bracket: TournamentBracket };
  expect(updated.bracket.rounds[1]!.matches[0]).toMatchObject({
    players: [first!.players[1], second!.players[0]],
    state: "ready",
    gameId: final.gameId,
  });
  const last = await score(final.id, 4, [2, 0]);
  expect(last.status).toBe(200);
  expect(await last.json()).toMatchObject({ bracket: { champion: first!.players[1] } });
  expect((await score(first!.id, 5, [2, 0])).status).toBe(409);
});

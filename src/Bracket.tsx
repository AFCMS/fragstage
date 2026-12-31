import type { SubmitEvent } from "react";
import { useState } from "react";
import { Link, useSearchParams } from "react-router";

import type {
  BracketMatch,
  GenerateBracket,
  TournamentBracket,
} from "../shared/tournament-bracket.ts";
import type { Tournament } from "../shared/tournament-roster.ts";
import { ActionButton, InputField, SelectField } from "./components/controls.tsx";
import { bracketApi, useBracket } from "./use-bracket.ts";
import { useTournaments } from "./use-tournaments.ts";

function BracketSetup({
  tournament,
  onGenerated,
}: {
  tournament: Tournament;
  onGenerated: (bracket: TournamentBracket) => void;
}) {
  const [seeds, setSeeds] = useState(tournament.participants);
  const [seeding, setSeeding] = useState<GenerateBracket["seeding"]>("manual");
  const [bestOf, setBestOf] = useState<GenerateBracket["bestOf"]>(1);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  function move(index: number, step: number) {
    setSeeds((current) => {
      const next = [...current];
      [next[index], next[index + step]] = [next[index + step]!, next[index]!];
      return next;
    });
  }

  async function generate(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setPending(true);
    try {
      const response = await bracketApi.$post({
        param: { id: String(tournament.id) },
        json: {
          rosterRevision: tournament.revision,
          participantIds: seeds.map(({ id }) => id),
          seeding,
          bestOf,
        },
      });
      if (response.status !== 201) {
        const result = await response.json();
        throw new Error("error" in result ? result.error : undefined);
      }
      onGenerated((await response.json()).bracket);
    } catch (failure) {
      setError(
        failure instanceof Error && failure.message
          ? failure.message
          : "Could not generate the bracket.",
      );
    } finally {
      setPending(false);
    }
  }

  return (
    <section className="panel bracket-setup" aria-labelledby="bracket-setup">
      <h2 id="bracket-setup">Generate a single-elimination bracket</h2>
      {seeds.length < 2 ? (
        <p>
          Add at least two participants to the{" "}
          <Link to={"/tournaments?tournament=" + tournament.id}>roster</Link> first.
        </p>
      ) : (
        <form method="post" onSubmit={generate}>
          <div className="match-format">
            <SelectField
              label="Seeding"
              name="seeding"
              value={seeding}
              options={[
                { value: "manual", label: "Manual" },
                { value: "random", label: "Random draw" },
              ]}
              onChange={setSeeding}
            />
            <SelectField
              label="Series"
              name="bestOf"
              value={bestOf}
              options={[
                { value: 1, label: "Best of 1" },
                { value: 3, label: "Best of 3" },
                { value: 5, label: "Best of 5" },
              ]}
              onChange={setBestOf}
            />
          </div>
          {seeding === "manual" ? (
            <ol className="bracket-seeds" aria-label="Seed order">
              {seeds.map(({ id, name }, index) => (
                <li key={id}>
                  <span>{name}</span>
                  <div className="bracket-move">
                    <ActionButton
                      aria-label={"Move " + name + " up"}
                      disabled={!index || pending}
                      onClick={() => move(index, -1)}
                    >
                      ↑
                    </ActionButton>
                    <ActionButton
                      aria-label={"Move " + name + " down"}
                      disabled={index === seeds.length - 1 || pending}
                      onClick={() => move(index, 1)}
                    >
                      ↓
                    </ActionButton>
                  </div>
                </li>
              ))}
            </ol>
          ) : (
            <p>
              All {seeds.length} participants will be shuffled once when you generate the bracket.
            </p>
          )}
          <p>
            Top seeds get any first-round byes. Generation locks the entrant list and series format.
          </p>
          <ActionButton type="submit" variant="primary" disabled={pending}>
            {pending ? "Generating…" : "Generate bracket"}
          </ActionButton>
          {error && <p role="alert">{error}</p>}
        </form>
      )}
    </section>
  );
}

function ScoreForm({
  match,
  tournamentId,
  bracket,
  onSaved,
  onCancel,
}: {
  match: BracketMatch;
  tournamentId: number;
  bracket: TournamentBracket;
  onSaved: (bracket: TournamentBracket) => void;
  onCancel: () => void;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const target = Math.floor(bracket.bestOf / 2) + 1;

  async function save(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    setError("");
    setPending(true);
    try {
      const response = await bracketApi.matches[":matchId"].$put({
        param: { id: String(tournamentId), matchId: String(match.id) },
        json: {
          revision: bracket.revision,
          scores: [Number(fields.get("first")), Number(fields.get("second"))],
        },
      });
      if (response.status !== 200) {
        const result = await response.json();
        throw new Error("error" in result ? result.error : undefined);
      }
      onSaved((await response.json()).bracket);
    } catch (failure) {
      setError(
        failure instanceof Error && failure.message ? failure.message : "Could not save the score.",
      );
    } finally {
      setPending(false);
    }
  }

  return (
    <form
      className="bracket-score"
      method="post"
      onSubmit={save}
      aria-label={"Score for match " + match.number}
    >
      <div className="match-format">
        <InputField
          label={match.players[0]!.name + " map wins"}
          name="first"
          type="number"
          min={0}
          max={target}
          step={1}
          required
          defaultValue={match.scores?.[0]}
        />
        <InputField
          label={match.players[1]!.name + " map wins"}
          name="second"
          type="number"
          min={0}
          max={target}
          step={1}
          required
          defaultValue={match.scores?.[1]}
        />
      </div>
      <div className="match-actions">
        <ActionButton type="submit" variant="primary" disabled={pending}>
          Save score
        </ActionButton>
        <ActionButton onClick={onCancel} disabled={pending}>
          Cancel
        </ActionButton>
      </div>
      {error && <p role="alert">{error}</p>}
    </form>
  );
}

function BracketBoard({
  bracket,
  tournamentId,
  onSaved,
}: {
  bracket: TournamentBracket;
  tournamentId: number;
  onSaved: (bracket: TournamentBracket) => void;
}) {
  const [editing, setEditing] = useState<number>();
  const seeds = new Map(bracket.seeds.map(({ id }, index) => [id, index + 1]));
  return (
    <>
      <div className="bracket-summary">
        <p>
          {bracket.seeds.length} participants · Best of {bracket.bestOf} ·{" "}
          {bracket.seeding === "random" ? "Random draw" : "Manual seeding"}
        </p>
        <output aria-live="polite">
          {bracket.champion && (
            <>
              Champion: <strong>{bracket.champion.name}</strong>
            </>
          )}
        </output>
      </div>
      <div className="bracket-board">
        {bracket.rounds.map(({ number, matches }) => (
          <section aria-labelledby={"round-" + number} key={number} className="bracket-round">
            <h2 id={"round-" + number}>
              {matches.length === 1
                ? "Final"
                : matches.length === 2
                  ? "Semifinals"
                  : matches.length === 4
                    ? "Quarterfinals"
                    : "Round of " + matches.length * 2}
            </h2>
            <ul className="bracket-matches">
              {matches.map((match) => (
                <li className="bracket-card" key={match.id}>
                  <h3>Match {match.number}</h3>
                  <ol className="bracket-players" aria-label="Lineup">
                    {match.players.map((player, index) => (
                      <li
                        key={index}
                        data-winner={player !== null && player.id === match.winner?.id}
                      >
                        {player && (
                          <span
                            className="bracket-seed"
                            aria-label={"Seed " + seeds.get(player.id)}
                          >
                            {seeds.get(player.id)}
                          </span>
                        )}
                        <span className="bracket-player-name">
                          {player?.name ?? (match.state === "bye" ? "Bye" : "Awaiting winner")}
                        </span>
                        {match.scores && (
                          <span
                            className="bracket-map-wins"
                            aria-label={match.scores[index] + " map wins"}
                          >
                            {match.scores[index]}
                          </span>
                        )}
                        {player !== null && player.id === match.winner?.id && (
                          <span className="sr-only">Winner</span>
                        )}
                      </li>
                    ))}
                  </ol>
                  {match.state === "bye" && <p>Advances by bye</p>}
                  {editing === match.id ? (
                    <ScoreForm
                      match={match}
                      tournamentId={tournamentId}
                      bracket={bracket}
                      onCancel={() => setEditing(undefined)}
                      onSaved={(next) => {
                        onSaved(next);
                        setEditing(undefined);
                      }}
                    />
                  ) : (
                    match.canRecord && (
                      <div className="bracket-card-actions">
                        <ActionButton onClick={() => setEditing(match.id)}>
                          {match.scores ? "Edit score" : "Record score"}
                        </ActionButton>
                        {match.state === "ready" && (
                          <Link
                            to={"/match?tournament=" + tournamentId + "&bracketMatch=" + match.id}
                          >
                            Configure match
                          </Link>
                        )}
                      </div>
                    )
                  )}
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </>
  );
}

function TournamentBracketView({ tournament }: { tournament: Tournament }) {
  const { bracket, failed, setBracket } = useBracket(tournament.id, true);
  if (failed) return <p role="alert">Could not load the bracket.</p>;
  if (bracket === undefined) return <output>Loading bracket…</output>;
  return bracket ? (
    <BracketBoard bracket={bracket} tournamentId={tournament.id} onSaved={setBracket} />
  ) : (
    <BracketSetup tournament={tournament} onGenerated={setBracket} />
  );
}

export function Bracket() {
  const [params, setParams] = useSearchParams();
  const { tournaments, failed } = useTournaments();
  const selected = params.get("tournament");
  const tournament =
    selected === null ? tournaments?.[0] : tournaments?.find(({ id }) => String(id) === selected);
  return (
    <>
      <h1>Tournament bracket</h1>
      {failed && <p role="alert">Could not load the tournaments.</p>}
      {!tournaments && !failed && <output>Loading tournaments…</output>}
      {tournaments?.length === 0 && (
        <p>
          <Link to="/tournaments">Create and save a tournament</Link> to generate its bracket.
        </p>
      )}
      {!!tournaments?.length && (
        <div className="bracket-selector">
          <SelectField
            label="Tournament"
            name="tournament"
            value={tournament?.id ?? null}
            options={tournaments.map(({ id, name }) => ({ value: id, label: name }))}
            onChange={(id) => setParams({ tournament: String(id) })}
          />
        </div>
      )}
      {tournament && <TournamentBracketView tournament={tournament} key={tournament.id} />}
    </>
  );
}

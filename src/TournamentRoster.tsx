import type { SubmitEvent } from "react";
import { useState } from "react";
import { Link, useSearchParams } from "react-router";

import type { RosterDraft, Tournament } from "../shared/tournament-roster.ts";
import { rosterSchema } from "../shared/tournament-roster.ts";
import { api } from "./api.ts";
import { ActionButton, InputField } from "./components/controls.tsx";
import { useTournaments } from "./use-tournaments.ts";

const emptyRoster: RosterDraft = { name: "", participants: [] };
const tournamentApi = api.api.tournaments;

function RosterEditor({
  saved,
  onSaved,
}: {
  saved?: Tournament;
  onSaved: (tournament: Tournament) => void;
}) {
  const [draft, setDraft] = useState<RosterDraft>(() =>
    saved ? { name: saved.name, participants: saved.participants } : emptyRoster,
  );
  const [pending, setPending] = useState<"save" | "duplicate">();
  const [message, setMessage] = useState("");

  async function duplicate() {
    if (!saved || pending) return;
    setPending("duplicate");
    setMessage("");
    try {
      const response = await tournamentApi[":id"].duplicate.$post({
        param: { id: String(saved.id) },
      });
      const body = await response.json();
      if (response.ok && "tournament" in body) onSaved(body.tournament);
      else setMessage(("error" in body && body.error) || "Could not duplicate this tournament.");
    } catch {
      setMessage(
        "Could not duplicate the tournament. Check the local Hono server before retrying.",
      );
    } finally {
      setPending(undefined);
    }
  }

  async function save(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const parsed = rosterSchema.safeParse(draft);
    if (!parsed.success) {
      setMessage(parsed.error.issues[0]?.message ?? "Check the roster fields.");
      return;
    }
    if (pending) return;
    setPending("save");
    setMessage("");
    try {
      const response = saved
        ? await tournamentApi[":id"].$put({
            param: { id: String(saved.id) },
            json: { revision: saved.revision, roster: parsed.data },
          })
        : await tournamentApi.$post({ json: parsed.data });
      const body = await response.json();
      if (response.ok && "tournament" in body) {
        const { tournament } = body;
        setDraft({
          name: tournament.name,
          participants: tournament.participants,
        });
        setMessage("Roster saved.");
        onSaved(tournament);
        return;
      }
      if ("tournament" in body) {
        const { tournament } = body;
        setDraft({ ...draft, participants: tournament.participants });
        onSaved(tournament);
      }
      setMessage(("error" in body && body.error) || "Could not save this roster.");
    } catch {
      setMessage(
        "Could not save the roster. Your edits are still here; check the local Hono server before retrying.",
      );
    } finally {
      setPending(undefined);
    }
  }

  return (
    <form className="roster-editor" onSubmit={save} method="post" action="/api/tournaments">
      <fieldset disabled={!!pending}>
        <legend className="sr-only">Tournament roster</legend>
        <section className="panel" aria-labelledby="tournament-details">
          <h2 id="tournament-details">{saved ? "Tournament details" : "New tournament"}</h2>
          <InputField
            label="Tournament name"
            name="tournament-name"
            value={draft.name}
            required
            maxLength={80}
            onChange={(event) => setDraft({ ...draft, name: event.target.value })}
          />
          {saved && (
            <div className="roster-copy">
              <ActionButton aria-describedby="tournament-copy-description" onClick={duplicate}>
                {pending === "duplicate" ? "Duplicating…" : "Duplicate tournament"}
              </ActionButton>
              <p id="tournament-copy-description">
                Copy the saved participants without the bracket or results.
              </p>
            </div>
          )}
        </section>

        <section className="panel" aria-labelledby="tournament-participants">
          <h2 id="tournament-participants">
            Participants <span className="roster-count">{draft.participants.length}</span>
          </h2>
          {saved?.participantsLocked ? (
            <>
              <p>
                The bracket has been generated. Duplicate this tournament to change participants.
              </p>
              <ol className="locked-roster">
                {saved.participants.map(({ id, name }) => (
                  <li key={id}>{name}</li>
                ))}
              </ol>
            </>
          ) : (
            <>
              {draft.participants.length === 0 && (
                <p>Add everyone who will play. They don’t need individual Steam accounts.</p>
              )}
              {draft.participants.map((participant, index) => (
                <div className="roster-row" key={participant.id}>
                  <InputField
                    label={"Participant " + (index + 1)}
                    name={"participant-" + participant.id}
                    value={participant.name}
                    required
                    maxLength={64}
                    onChange={(event) => {
                      const name = event.target.value;
                      setDraft({
                        ...draft,
                        participants: draft.participants.map((item) =>
                          item.id === participant.id ? { ...item, name } : item,
                        ),
                      });
                    }}
                  />
                  <ActionButton
                    aria-label={"Remove participant " + (participant.name || String(index + 1))}
                    onClick={() =>
                      setDraft({
                        ...draft,
                        participants: draft.participants.filter(({ id }) => id !== participant.id),
                      })
                    }
                  >
                    Remove
                  </ActionButton>
                </div>
              ))}
              <ActionButton
                onClick={() =>
                  setDraft({
                    ...draft,
                    participants: [...draft.participants, { id: crypto.randomUUID(), name: "" }],
                  })
                }
              >
                Add participant
              </ActionButton>
            </>
          )}
        </section>
        <div className="roster-actions">
          <ActionButton type="submit" variant="primary">
            {pending === "save" ? "Saving…" : "Save roster"}
          </ActionButton>
          {saved && (
            <>
              <Link to={"/bracket?tournament=" + saved.id}>Open bracket</Link>
              <Link to={"/match?tournament=" + saved.id}>Configure a match</Link>
            </>
          )}
        </div>
      </fieldset>
      <output className="roster-message">{message}</output>
    </form>
  );
}

export function TournamentRoster() {
  const [params, setParams] = useSearchParams();
  const { tournaments, remember, failed } = useTournaments();
  const selected = params.get("tournament");
  const saved = selected
    ? tournaments?.find(({ id }) => String(id) === selected)
    : tournaments?.[0];
  const missing = selected && selected !== "new" && !saved;
  return (
    <>
      <h1>Tournaments</h1>
      <div className="roster-layout">
        <aside className="panel roster-index" aria-label="Tournament selection">
          <h2>Saved tournaments</h2>
          <Link to="/tournaments?tournament=new">New tournament</Link>
          <ul>
            {tournaments?.map(({ id, name }) => (
              <li key={id}>
                <Link
                  to={"/tournaments?tournament=" + id}
                  aria-current={saved?.id === id ? "page" : undefined}
                >
                  {name}
                </Link>
              </li>
            ))}
          </ul>
          <Link to="/steam-accounts">Manage shared Steam accounts</Link>
        </aside>
        {failed && <p>Could not load tournaments from the local Hono server.</p>}
        {!failed && !tournaments && <output>Loading tournaments…</output>}
        {tournaments &&
          (missing ? (
            <p>This tournament wasn’t found. Choose a saved tournament or create a new one.</p>
          ) : (
            <RosterEditor
              key={saved?.id ?? "new"}
              saved={saved}
              onSaved={(tournament) => {
                remember(tournament);
                if (saved?.id !== tournament.id) setParams({ tournament: String(tournament.id) });
              }}
            />
          ))}
      </div>
    </>
  );
}

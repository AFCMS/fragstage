import type { SubmitEvent } from "react";
import { useState } from "react";
import { Link, useSearchParams } from "react-router";

import type { RosterDraft, Tournament } from "../shared/tournament-roster.ts";
import { rosterSchema } from "../shared/tournament-roster.ts";
import { api } from "./api.ts";
import { ActionButton, InputField, SteamIdField } from "./components/controls.tsx";
import { useTournaments } from "./use-tournaments.ts";

const emptyRoster: RosterDraft = { name: "", participants: [], accounts: [] };
const tournamentApi = api.api.tournaments;

function RosterEditor({
  saved,
  onSaved,
}: {
  saved?: Tournament;
  onSaved: (tournament: Tournament) => void;
}) {
  const [draft, setDraft] = useState<RosterDraft>(() =>
    saved
      ? { name: saved.name, participants: saved.participants, accounts: saved.accounts }
      : emptyRoster,
  );
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");

  async function save(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const parsed = rosterSchema.safeParse(draft);
    if (!parsed.success) {
      setMessage(parsed.error.issues[0]?.message ?? "Check the roster fields.");
      return;
    }
    if (pending) return;
    setPending(true);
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
          accounts: tournament.accounts,
        });
        setMessage("Roster saved.");
        onSaved(tournament);
        return;
      }
      setMessage(("error" in body && body.error) || "Could not save this roster.");
    } catch {
      setMessage(
        "Could not save the roster. Your edits are still here; check the local Hono server before retrying.",
      );
    } finally {
      setPending(false);
    }
  }

  return (
    <form className="roster-editor" onSubmit={save} method="post" action="/api/tournaments">
      <fieldset disabled={pending}>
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
        </section>

        <section className="panel" aria-labelledby="tournament-participants">
          <h2 id="tournament-participants">
            Participants <span className="roster-count">{draft.participants.length}</span>
          </h2>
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
        </section>

        <section className="panel" aria-labelledby="tournament-accounts">
          <h2 id="tournament-accounts">
            Steam accounts <span className="roster-count">{draft.accounts.length}</span>
          </h2>
          <p>
            Register each shared account once, then assign it to a participant for a match. Only a
            label and SteamID64 are needed.
          </p>
          {draft.accounts.map((account, index) => (
            <div className="roster-row roster-account" key={account.id}>
              <InputField
                label={"Account " + (index + 1) + " label"}
                name={"account-" + account.id}
                value={account.name}
                required
                maxLength={80}
                onChange={(event) => {
                  const name = event.target.value;
                  setDraft({
                    ...draft,
                    accounts: draft.accounts.map((item) =>
                      item.id === account.id ? { ...item, name } : item,
                    ),
                  });
                }}
              />
              <SteamIdField
                label={"Account " + (index + 1) + " SteamID64"}
                name={"steam-" + account.id}
                value={account.steamId}
                onChange={(event) => {
                  const steamId = event.target.value;
                  setDraft({
                    ...draft,
                    accounts: draft.accounts.map((item) =>
                      item.id === account.id ? { ...item, steamId } : item,
                    ),
                  });
                }}
              />
              <ActionButton
                aria-label={"Remove account " + (account.name || String(index + 1))}
                onClick={() =>
                  setDraft({
                    ...draft,
                    accounts: draft.accounts.filter(({ id }) => id !== account.id),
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
                accounts: [...draft.accounts, { id: crypto.randomUUID(), name: "", steamId: "" }],
              })
            }
          >
            Add Steam account
          </ActionButton>
        </section>
        <div className="roster-actions">
          <ActionButton type="submit" variant="primary">
            {pending ? "Saving…" : "Save roster"}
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
                if (!saved) setParams({ tournament: String(tournament.id) });
              }}
            />
          ))}
      </div>
    </>
  );
}

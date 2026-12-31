import type { InferResponseType } from "hono/client";
import type { ChangeEvent, SubmitEvent } from "react";
import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router";

import type { MatchConfig } from "../scripts/match-config.ts";
import { matchSchema, steamId64 } from "../scripts/match-config.ts";
import type { Tournament } from "../shared/tournament-roster.ts";
import { api } from "./api.ts";
import {
  ActionButton,
  AutocompleteField,
  InputField,
  SelectField,
  SteamIdField,
} from "./components/controls.tsx";
import { useBracket } from "./use-bracket.ts";
import { useBuilds } from "./use-builds.ts";
import { useTournaments } from "./use-tournaments.ts";

const sessionApi = api.api.cs2.session;
type Session = InferResponseType<typeof sessionApi.$get, 200>;
type Team = MatchConfig["teams"][number];
type Pairing = { tournamentId: number; matchId: number };
const wingmanMaps = [
  "de_nuke",
  "de_inferno",
  "de_overpass",
  "de_vertigo",
  "de_cbble",
  "de_debris",
  "de_eldorado",
  "de_poseidon",
];
const fallbackMaps = [
  ...wingmanMaps,
  "de_ancient",
  "de_anubis",
  "de_dust2",
  "de_mirage",
  "de_train",
];
const initialMatch: MatchConfig = {
  id: 1,
  mode: "wingman",
  teams: [
    { name: "Team 1", players: [{ alias: "", steamId: "" }] },
    { name: "Team 2", players: [{ alias: "", steamId: "" }] },
  ],
  maps: [{ name: "de_nuke", firstTeamSide: "ct" }],
};

const phases: Record<Session["phase"], string> = {
  idle: "Not running",
  starting: "Starting CS2 and loading the match…",
  running: "Match ready",
  between: "Server is running. Load the next match.",
  loading: "Loading the next match…",
  stopping: "Stopping CS2…",
  failed: "CS2 could not run this match",
};

function stationKey(tournamentId: number) {
  return "fragstage.stations." + tournamentId;
}

function withStationAccounts(match: MatchConfig, pairing?: Pairing): MatchConfig {
  if (!pairing) return match;
  try {
    const stored: unknown = JSON.parse(
      sessionStorage.getItem(stationKey(pairing.tournamentId)) ?? "null",
    );
    if (
      Array.isArray(stored) &&
      stored.length === 2 &&
      stored.every((id) => steamId64.safeParse(id).success)
    ) {
      const [first, second] = match.teams;
      return {
        ...match,
        teams: [
          { ...first, players: [{ ...first.players[0]!, steamId: String(stored[0]) }] },
          { ...second, players: [{ ...second.players[0]!, steamId: String(stored[1]) }] },
        ],
      };
    }
  } catch {
    // The operator can still select accounts when browser storage is unavailable.
  }
  return match;
}

function useSession(pending: boolean) {
  const [session, setSession] = useState<Session>();
  const [offline, setOffline] = useState(false);
  useEffect(() => {
    if (pending) return;
    const request = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const response = await sessionApi.$get(undefined, { init: { signal: request.signal } });
        if (!response.ok) throw new Error("Could not read the CS2 status.");
        const next = await response.json();
        if (!request.signal.aborted) {
          setSession(next);
          setOffline(false);
        }
      } catch {
        if (!request.signal.aborted) setOffline(true);
      } finally {
        if (!request.signal.aborted)
          timer = setTimeout(() => {
            void refresh();
          }, 1_000);
      }
    }
    void refresh();
    return () => {
      request.abort();
      clearTimeout(timer);
    };
  }, [pending]);
  return { session, setSession, offline };
}

function downloadMatch(match: MatchConfig) {
  const json = new Blob([JSON.stringify(match, null, 2) + "\n"], { type: "application/json" });
  const href = URL.createObjectURL(json);
  const link = document.createElement("a");
  link.href = href;
  link.download = "fragstage-match-" + match.id + ".json";
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(href), 1_000);
}

function lineupOptions(
  options: { value: string; label: string }[],
  current: string,
  used: string[],
) {
  const choices = options.map((option) => ({
    ...option,
    disabled: option.value !== current && used.includes(option.value.toLowerCase()),
  }));
  if (current && !choices.some(({ value }) => value === current)) {
    choices.unshift({ value: current, label: current + " (manual)", disabled: false });
  }
  return [{ value: "", label: "Clear selection" }, ...choices];
}

function TeamEditor({
  team,
  number,
  tournament,
  lineup,
  fixedPlayers,
  onChange,
}: {
  team: Team;
  number: number;
  tournament?: Tournament;
  lineup: Team["players"];
  fixedPlayers: boolean;
  onChange: (value: Team) => void;
}) {
  function updatePlayer(slot: number, field: "alias" | "steamId", value: string) {
    const players = team.players.map((player, index) =>
      index === slot ? { ...player, [field]: value } : player,
    );
    onChange({ ...team, players });
  }
  return (
    <fieldset className="match-team">
      <legend>Team {number}</legend>
      <InputField
        label="Team name"
        name={"team-" + number}
        required
        maxLength={64}
        value={team.name}
        onChange={(event) => onChange({ ...team, name: event.target.value })}
      />
      {team.players.map((player, index) => {
        const label = "Player " + (index + 1);
        const suffix = number + "-" + index;
        const others = lineup.filter((item) => item !== player);
        return (
          <div className="match-player" key={index}>
            {!fixedPlayers && tournament?.participants.length ? (
              <SelectField
                label={label + " participant"}
                name={"alias-" + suffix}
                value={player.alias || null}
                placeholder="Choose a participant"
                options={lineupOptions(
                  tournament.participants.map(({ name }) => ({ value: name, label: name })),
                  player.alias,
                  others.map(({ alias }) => alias.toLowerCase()),
                )}
                onChange={(alias) => updatePlayer(index, "alias", alias)}
              />
            ) : (
              <InputField
                label={label + " alias"}
                name={"alias-" + suffix}
                required
                maxLength={64}
                readOnly={fixedPlayers}
                value={player.alias}
                onChange={(event) => updatePlayer(index, "alias", event.target.value)}
              />
            )}
            {tournament?.accounts.length ? (
              <SelectField
                label={label + " Steam account"}
                name={"steam-" + suffix}
                value={player.steamId || null}
                placeholder="Choose an account"
                options={lineupOptions(
                  tournament.accounts.map(({ name, steamId }) => ({
                    value: steamId,
                    label: name + " · " + steamId.slice(-4),
                  })),
                  player.steamId,
                  others.map(({ steamId }) => steamId),
                )}
                onChange={(steamId) => updatePlayer(index, "steamId", steamId)}
              />
            ) : (
              <SteamIdField
                label={label + " SteamID64"}
                name={"steam-" + suffix}
                value={player.steamId}
                onChange={(event) => updatePlayer(index, "steamId", event.target.value)}
              />
            )}
          </div>
        );
      })}
    </fieldset>
  );
}

export function MatchEditor() {
  const [params] = useSearchParams();
  const tournamentId = Number(params.get("tournament"));
  const matchId = params.get("bracketMatch");
  if (matchId !== null && Number.isSafeInteger(tournamentId) && tournamentId > 0) {
    return (
      <BracketMatchEditor
        tournamentId={tournamentId}
        matchId={Number(matchId)}
        key={tournamentId + ":" + matchId}
      />
    );
  }
  return <MatchEditorForm initial={initialMatch} />;
}

function BracketMatchEditor({ tournamentId, matchId }: { tournamentId: number; matchId: number }) {
  const { bracket, failed } = useBracket(tournamentId);
  const match = bracket?.rounds.flatMap(({ matches }) => matches).find(({ id }) => id === matchId);
  const [first, second] = match?.players ?? [];
  const back = "/bracket?tournament=" + tournamentId;
  if (!bracket || !match || match.state !== "ready" || !first || !second)
    return (
      <>
        <h1>Configure match</h1>
        <output className="build-status">
          {failed
            ? "Could not read the bracket."
            : bracket === undefined
              ? "Loading bracket match…"
              : "This bracket match is not ready to play."}
        </output>
        <Link to={back}>Back to bracket</Link>
      </>
    );

  function team(name: string): Team {
    return { name, players: [{ alias: name, steamId: "" }] };
  }
  return (
    <MatchEditorForm
      pairing={{ tournamentId, matchId }}
      initial={{
        id: match.gameId,
        mode: "wingman",
        teams: [team(first.name), team(second.name)],
        maps: wingmanMaps
          .filter((name) => name !== "de_cbble")
          .slice(0, bracket.bestOf)
          .map((name) => ({ name, firstTeamSide: "ct" })),
      }}
    />
  );
}

function MatchEditorForm({ initial, pairing }: { initial: MatchConfig; pairing?: Pairing }) {
  const [match, setMatch] = useState(() => withStationAccounts(initial, pairing));
  const [buildId, setBuildId] = useState("");
  const [pending, setPending] = useState(false);
  const [feedback, setFeedback] = useState("");
  const { builds, failed: buildsFailed } = useBuilds();
  const [params, setParams] = useSearchParams();
  const { tournaments, failed: tournamentsFailed } = useTournaments();
  const tournamentId = params.get("tournament");
  const tournament = tournaments?.find(({ id }) => String(id) === tournamentId);
  const lineup = match.teams.flatMap(({ players }) => players);
  const { session, setSession, offline } = useSession(pending);
  const phase = session?.phase;
  const between = phase === "between";
  const active =
    phase === "starting" ||
    phase === "loading" ||
    phase === "running" ||
    between ||
    phase === "stopping";
  const selectedBuild = active ? session?.buildId : buildId;
  const build = selectedBuild ? builds?.find(({ id }) => id === selectedBuild) : builds?.[0];
  const mapNames = build?.maps ?? fallbackMaps;
  const suggestions =
    match.mode === "wingman"
      ? [
          ...wingmanMaps.filter((name) => mapNames.includes(name)),
          ...mapNames.filter((name) => !wingmanMaps.includes(name)),
        ]
      : mapNames;

  function readConfig(value: unknown) {
    const parsed = matchSchema.safeParse(value);
    if (!parsed.success) {
      setFeedback(parsed.error.issues[0]?.message ?? "Invalid match configuration.");
      return;
    }
    if (
      pairing &&
      (parsed.data.id !== initial.id ||
        parsed.data.mode !== initial.mode ||
        parsed.data.maps.length !== initial.maps.length ||
        !parsed.data.teams.every(
          ({ players }, index) =>
            players.length === 1 && players[0]?.alias === initial.teams[index]?.players[0]?.alias,
        ))
    ) {
      setFeedback("This JSON does not match the bracket pairing and series format.");
      return;
    }
    if (tournament) {
      const roster = new Set(tournament.participants.map(({ name }) => name.toLowerCase()));
      const participants = parsed.data.teams.flatMap(({ players }) =>
        players.map(({ alias }) => alias.toLowerCase()).filter((name) => roster.has(name)),
      );
      if (new Set(participants).size !== participants.length) {
        setFeedback("Choose each tournament participant only once per match.");
        return;
      }
    }
    return parsed.data;
  }

  function save() {
    const config = readConfig(match);
    if (!config) return;
    downloadMatch(config);
    setFeedback("Match JSON downloaded.");
  }

  async function load(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (!file) return;
    if (file.size > 16 * 1024) {
      setFeedback("This JSON file is too large for a match configuration.");
      return;
    }
    try {
      const config = readConfig(JSON.parse(await file.text()));
      if (!config) return;
      setMatch(config);
      setFeedback("Match JSON loaded. Review it before starting CS2.");
    } catch {
      setFeedback("Could not read a valid JSON file.");
    }
  }

  function changeMapCount(count: number) {
    const maps = match.maps.slice(0, count);
    for (const name of suggestions) {
      if (maps.length >= count) break;
      if (!maps.some((map) => map.name === name)) maps.push({ name, firstTeamSide: "ct" });
    }
    while (maps.length < count) maps.push({ name: "", firstTeamSide: "ct" });
    setMatch({ ...match, maps });
  }

  function resizeTeam(team: Team, count: number) {
    return {
      ...team,
      players: Array.from(
        { length: count },
        (_, index) => team.players[index] ?? { alias: "", steamId: "" },
      ),
    };
  }

  function editMap(slot: number, patch: Partial<MatchConfig["maps"][number]>) {
    const maps = match.maps.map((map, index) => (index === slot ? { ...map, ...patch } : map));
    setMatch({ ...match, maps });
  }

  async function start(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || (active && !between)) return;
    const config = readConfig(match);
    if (!config || !build) return;
    setPending(true);
    setFeedback("");
    try {
      const response = await sessionApi.$post({
        json: { buildId: build.id, match: config, pairing },
      });
      if (response.status === 202) {
        setSession(await response.json());
        if (pairing) {
          try {
            sessionStorage.setItem(
              stationKey(pairing.tournamentId),
              JSON.stringify(config.teams.map(({ players }) => players[0]!.steamId)),
            );
          } catch {
            // Remembering stations is optional; the match has already been accepted.
          }
        }
      } else {
        const body: { error?: string } = await response.json();
        setFeedback(body.error ?? "Could not start CS2.");
      }
    } catch {
      setFeedback("Could not request CS2 startup. Check that the local Hono server is running.");
    } finally {
      setPending(false);
    }
  }

  async function stop() {
    if (pending) return;
    setPending(true);
    setFeedback("");
    try {
      const response = await sessionApi.$delete();
      if (!response.ok) throw new Error("Could not request shutdown.");
      setSession(await response.json());
    } catch {
      setFeedback("Could not request CS2 shutdown. Check that the local Hono server is running.");
    } finally {
      setPending(false);
    }
  }

  return (
    <>
      <h1>Configure match</h1>
      {pairing && (
        <p className="build-status">
          <Link to={"/bracket?tournament=" + pairing.tournamentId}>Back to bracket</Link>
          {" · "}Completed scores are imported from MatchZy.
        </p>
      )}
      <form className="match-form" method="post" action="/api/cs2/session" onSubmit={start}>
        <div className="match-editor">
          <section aria-labelledby="format-heading" className="panel">
            <h2 id="format-heading">Match format</h2>
            <div className="match-format">
              <InputField
                label="Match ID"
                type="number"
                name="match-id"
                min={1}
                max={2147483647}
                required
                readOnly={!!pairing}
                value={match.id || ""}
                onChange={(event) => setMatch({ ...match, id: Number(event.target.value) })}
              />
              <SelectField<MatchConfig["mode"]>
                label="Game mode"
                name="mode"
                value={match.mode}
                disabled={!!pairing}
                options={[
                  { value: "wingman", label: "Wingman" },
                  { value: "competitive", label: "Competitive" },
                ]}
                onChange={(mode) => setMatch({ ...match, mode })}
              />
              <SelectField
                label="Players per team"
                name="team-size"
                value={match.teams[0].players.length}
                disabled={!!pairing}
                options={[1, 2, 3, 4, 5].map((count) => ({
                  value: count,
                  label: String(count),
                  disabled: match.mode === "wingman" && count > 2,
                }))}
                onChange={(count) => {
                  setMatch({
                    ...match,
                    teams: [resizeTeam(match.teams[0], count), resizeTeam(match.teams[1], count)],
                  });
                }}
              />
              <SelectField
                label="Series"
                name="series"
                value={match.maps.length}
                disabled={!!pairing}
                options={[1, 3, 5].map((value) => ({ value, label: "Best of " + value }))}
                onChange={changeMapCount}
              />
            </div>
          </section>

          <section aria-labelledby="maps-heading" className="panel">
            <h2 id="maps-heading">Maps</h2>
            {match.maps.map((map, index) => (
              <div className="match-map" key={index}>
                <AutocompleteField
                  label={"Map " + (index + 1)}
                  name={"map-" + index}
                  options={suggestions}
                  value={map.name}
                  onChange={(name) => editMap(index, { name })}
                />
                <SelectField<"ct" | "t">
                  label="Team 1 starts as"
                  name={"map-side-" + index}
                  value={map.firstTeamSide}
                  options={[
                    { value: "ct", label: "CT" },
                    { value: "t", label: "T" },
                  ]}
                  onChange={(firstTeamSide) => editMap(index, { firstTeamSide })}
                />
              </div>
            ))}
          </section>

          <section aria-labelledby="players-heading" className="panel">
            <h2 id="players-heading">Players</h2>
            <div className="match-roster-source">
              <SelectField
                label="Tournament roster"
                name="tournament"
                disabled={!!pairing}
                value={tournament?.id ?? 0}
                options={[
                  { value: 0, label: "Manual entry" },
                  ...(tournaments ?? []).map(({ id, name }) => ({ value: id, label: name })),
                ]}
                onChange={(id) =>
                  setParams(
                    (previous) => {
                      const next = new URLSearchParams(previous);
                      if (id) next.set("tournament", String(id));
                      else next.delete("tournament");
                      next.delete("bracketMatch");
                      return next;
                    },
                    { replace: true },
                  )
                }
              />
              <Link to={tournament ? "/tournaments?tournament=" + tournament.id : "/tournaments"}>
                Manage rosters
              </Link>
            </div>
            {tournamentsFailed && (
              <p>Could not load tournament rosters. Manual entry is still available.</p>
            )}
            {tournamentId && tournaments && !tournament && (
              <p>This tournament wasn’t found. Select another roster or use manual entry.</p>
            )}
            <div className="match-teams">
              <TeamEditor
                team={match.teams[0]}
                number={1}
                tournament={tournament}
                lineup={lineup}
                fixedPlayers={!!pairing}
                onChange={(team) => setMatch({ ...match, teams: [team, match.teams[1]] })}
              />
              <TeamEditor
                team={match.teams[1]}
                number={2}
                tournament={tournament}
                lineup={lineup}
                fixedPlayers={!!pairing}
                onChange={(team) => setMatch({ ...match, teams: [match.teams[0], team] })}
              />
            </div>
          </section>
        </div>

        <aside className="match-sidebar" aria-label="Match actions">
          <section className="panel">
            <h2>CS2 server</h2>
            <SelectField
              label="Installed build"
              name="build"
              disabled={active}
              value={build?.id ?? null}
              placeholder="No build selected"
              onChange={setBuildId}
              options={(builds ?? []).map((item) => {
                const css = item.plugins.find(([name]) => name === "CounterStrikeSharp");
                return { value: item.id, label: css ? "CSS " + css[1] + " · " + item.id : item.id };
              })}
            />
            {buildsFailed && <p>Could not read the installed builds.</p>}
            {builds?.length === 0 && (
              <p>
                Run <code>pnpm cs2:setup</code> on this computer to provision a build.
              </p>
            )}
            <output className="build-status match-status">
              {offline
                ? "Hono is unavailable"
                : session
                  ? phases[session.phase]
                  : "Checking CS2 status…"}
              {session?.message && <span>{session.message}</span>}
              {session?.scores && <span>Last series score: {session.scores.join("–")}</span>}
              {session?.resultMessage && <span>{session.resultMessage}</span>}
            </output>
            {session?.phase === "running" && !session.resultMessage && (
              <p>
                Match {session.matchId} started on {session.map}.{" "}
                {session.address ? (
                  <>
                    Join with <code>connect {session.address}</code>.
                  </>
                ) : (
                  <>
                    Join with <code>connect &lt;host LAN IP&gt;:{session.port}</code>, using the
                    host’s IP on your network.
                  </>
                )}{" "}
                If already connected, stay on the server. Type <code>.ready</code> once both players
                are at their stations.
              </p>
            )}
            <div className="match-actions">
              <ActionButton
                type="submit"
                variant="primary"
                disabled={!build || pending || (active && !between) || offline || !session}
              >
                {between ? "Load next match" : "Start CS2"}
              </ActionButton>
              <ActionButton
                onClick={() => {
                  void stop();
                }}
                disabled={!active || pending || offline || phase === "stopping"}
              >
                Stop CS2
              </ActionButton>
            </div>
          </section>
          <section className="panel">
            <h2>Match file</h2>
            <InputField
              label="Load match JSON"
              name="match-file"
              type="file"
              accept=".json,application/json"
              onChange={(event) => {
                void load(event);
              }}
            />
            <ActionButton onClick={save}>Save match JSON</ActionButton>
          </section>
          {feedback && <output className="match-feedback">{feedback}</output>}
        </aside>
      </form>
    </>
  );
}

import type { InferResponseType } from "hono/client";
import type { ChangeEvent, SubmitEvent } from "react";
import { useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router";

import type { MatchConfig } from "../scripts/match-config.ts";
import {
  defaultRoundsToWin,
  matchSchema,
  maxRoundsToWin,
  steamId64,
} from "../scripts/match-config.ts";
import type { SteamAccount, SteamSettings } from "../shared/steam-accounts.ts";
import type { Tournament } from "../shared/tournament-roster.ts";
import { api } from "./api.ts";
import { ActionButton, InputField, SelectField, SteamIdField } from "./components/controls.tsx";
import { useBracket } from "./use-bracket.ts";
import { useBuilds } from "./use-builds.ts";
import { useSteamSettings } from "./use-steam-settings.ts";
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
  roundsToWin: defaultRoundsToWin.wingman,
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
  checking: "Checking MatchZy…",
  blocked: "Another match is loaded",
  canceling: "Canceling the match…",
  stopping: "Stopping CS2…",
  failed: "CS2 could not run this match",
};

function stationKey(tournamentId: number) {
  return "fragstage.stations." + tournamentId;
}

function readStations(pairing?: Pairing) {
  if (!pairing) return;
  try {
    const stored: unknown = JSON.parse(
      sessionStorage.getItem(stationKey(pairing.tournamentId)) ?? "null",
    );
    const saved = Array.isArray(stored) ? { revision: 1, accounts: stored } : stored;
    if (saved && typeof saved === "object" && "accounts" in saved && "revision" in saved) {
      const { accounts, revision } = saved;
      if (Array.isArray(accounts) && accounts.length === 2 && accounts[0] !== accounts[1]) {
        const first = steamId64.safeParse(accounts[0]);
        const second = steamId64.safeParse(accounts[1]);
        if (first.success && second.success && typeof revision === "number") {
          return { revision, accounts: [first.data, second.data] };
        }
      }
    }
  } catch {
    // The configured defaults still work when browser storage is unavailable.
  }
}

function withStationAccounts(
  match: MatchConfig,
  settings: SteamSettings | undefined,
  remembered: ReturnType<typeof readStations>,
): MatchConfig {
  const defaults =
    remembered && (!settings || remembered.revision === settings.revision)
      ? remembered.accounts
      : settings?.defaults.map(
          (id) => settings.accounts.find((account) => account.id === id)?.steamId,
        );
  if (!defaults?.some(Boolean)) return match;

  function withStation(team: Team, steamId?: string): Team {
    if (!steamId || !team.players[0]) return team;
    return { ...team, players: [{ ...team.players[0], steamId }, ...team.players.slice(1)] };
  }
  return {
    ...match,
    teams: [withStation(match.teams[0], defaults[0]), withStation(match.teams[1], defaults[1])],
  };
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
  accounts,
  lineup,
  fixedPlayers,
  onChange,
}: {
  team: Team;
  number: number;
  tournament?: Tournament;
  accounts?: SteamAccount[];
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
            {accounts?.length ? (
              <SelectField
                label={label + " Steam account"}
                name={"steam-" + suffix}
                value={player.steamId || null}
                placeholder="Choose an account"
                options={lineupOptions(
                  accounts.map(({ name, steamId }) => ({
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
        roundsToWin: defaultRoundsToWin.wingman,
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
  const [draft, setMatch] = useState(initial);
  const [remembered] = useState(() => readStations(pairing));
  const [accountsEdited, setAccountsEdited] = useState(false);
  const [manualAccounts, setManualAccounts] = useState(false);
  const { settings, failed: settingsFailed } = useSteamSettings();
  const match =
    accountsEdited || (!settings && !settingsFailed)
      ? draft
      : withStationAccounts(draft, settings, remembered);
  const accounts = manualAccounts ? undefined : settings?.accounts;
  const [buildId, setBuildId] = useState("");
  const [pending, setPending] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [cancelTarget, setCancelTarget] = useState<Session["cancelTarget"]>();
  const cancelDialog = useRef<HTMLDialogElement>(null);
  const { builds, failed: buildsFailed } = useBuilds();
  const [params, setParams] = useSearchParams();
  const { tournaments, failed: tournamentsFailed } = useTournaments();
  const tournamentId = params.get("tournament");
  const tournament = tournaments?.find(({ id }) => String(id) === tournamentId);
  const lineup = match.teams.flatMap(({ players }) => players);
  const { session, setSession, offline } = useSession(pending);
  const phase = session?.phase;
  const between = phase === "between";
  const active = phase !== undefined && phase !== "idle" && phase !== "failed";
  const selectedBuild = active ? session?.buildId : buildId;
  const build = selectedBuild ? builds?.find(({ id }) => id === selectedBuild) : builds?.[0];
  const mapNames = build?.maps ?? fallbackMaps;
  const availableMaps =
    match.mode === "wingman"
      ? [
          ...wingmanMaps.filter((name) => mapNames.includes(name)),
          ...mapNames.filter((name) => !wingmanMaps.includes(name)),
        ]
      : mapNames;
  const mapOptions = availableMaps.map((name) => ({ value: name, label: name }));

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
      setAccountsEdited(true);
      setMatch(config);
      setFeedback("Match JSON loaded. Review it before starting CS2.");
    } catch {
      setFeedback("Could not read a valid JSON file.");
    }
  }

  function changeMapCount(count: number) {
    const maps = match.maps.slice(0, count);
    for (const name of availableMaps) {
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

  function editTeam(slot: 0 | 1, team: Team) {
    if (team.players[0]?.steamId !== match.teams[slot].players[0]?.steamId) setAccountsEdited(true);
    const teams: MatchConfig["teams"] = [...match.teams];
    teams[slot] = team;
    setMatch({ ...match, teams });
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
              JSON.stringify({
                revision: settings?.revision ?? remembered?.revision ?? 1,
                accounts: config.teams.map(({ players }) => players[0]!.steamId),
              }),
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

  async function cancelMatch(key: string) {
    if (pending) return;
    setPending(true);
    setFeedback("");
    try {
      const response = await sessionApi.cancel.$post({ json: { key } });
      if (response.status === 202) setSession(await response.json());
      else {
        const body: { error?: string } = await response.json();
        setFeedback(body.error ?? "Could not cancel the match.");
      }
    } catch {
      setFeedback("Could not request cancellation. Check that the local Hono server is running.");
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
                onChange={(mode) =>
                  setMatch({
                    ...match,
                    mode,
                    roundsToWin:
                      match.roundsToWin === defaultRoundsToWin[match.mode]
                        ? defaultRoundsToWin[mode]
                        : match.roundsToWin,
                  })
                }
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
              <InputField
                label="Rounds to win (per map)"
                type="number"
                name="rounds-to-win"
                min={1}
                max={maxRoundsToWin}
                step={1}
                required
                value={Number.isNaN(match.roundsToWin) ? "" : match.roundsToWin}
                onChange={(event) =>
                  setMatch({ ...match, roundsToWin: event.target.valueAsNumber })
                }
              />
            </div>
          </section>

          <section aria-labelledby="maps-heading" className="panel">
            <h2 id="maps-heading">Maps</h2>
            {match.maps.map((map, index) => (
              <div className="match-map" key={index}>
                <SelectField
                  label={"Map " + (index + 1)}
                  name={"map-" + index}
                  value={map.name || null}
                  placeholder="Choose a map"
                  options={
                    map.name && !availableMaps.includes(map.name)
                      ? [
                          {
                            value: map.name,
                            label: build ? map.name + " (not installed)" : map.name,
                            disabled: !!build,
                          },
                          ...mapOptions,
                        ]
                      : mapOptions
                  }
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
            <div className="match-account-actions">
              <Link to="/steam-accounts">Manage Steam accounts</Link>
              {!!settings?.accounts.length && (
                <ActionButton onClick={() => setManualAccounts(!manualAccounts)}>
                  {manualAccounts ? "Use saved Steam accounts" : "Enter SteamIDs manually"}
                </ActionButton>
              )}
            </div>
            {settingsFailed && (
              <p>Could not load shared Steam accounts. You can enter SteamIDs manually.</p>
            )}
            <div className="match-teams">
              <TeamEditor
                team={match.teams[0]}
                number={1}
                tournament={tournament}
                accounts={accounts}
                lineup={lineup}
                fixedPlayers={!!pairing}
                onChange={(team) => editTeam(0, team)}
              />
              <TeamEditor
                team={match.teams[1]}
                number={2}
                tournament={tournament}
                accounts={accounts}
                lineup={lineup}
                fixedPlayers={!!pairing}
                onChange={(team) => editTeam(1, team)}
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
                {active ? "Load next match" : "Start CS2"}
              </ActionButton>
              {session?.cancelTarget && (
                <ActionButton
                  disabled={pending || offline}
                  onClick={() => {
                    setCancelTarget(session.cancelTarget);
                    cancelDialog.current?.showModal();
                  }}
                >
                  Cancel match
                </ActionButton>
              )}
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
      <dialog
        ref={cancelDialog}
        className="match-cancel-dialog"
        aria-labelledby="match-cancel-title"
        aria-describedby="match-cancel-description"
        onClose={(event) => {
          if (event.currentTarget.returnValue === "cancel-match" && cancelTarget)
            void cancelMatch(cancelTarget.key);
          event.currentTarget.returnValue = "";
          setCancelTarget(undefined);
        }}
      >
        <h2 id="match-cancel-title">Cancel match {cancelTarget?.matchId}?</h2>
        <p id="match-cancel-description">
          This abandons the current match without awarding a winner. The CS2 server stays running.
        </p>
        <form method="dialog" className="match-actions">
          <ActionButton type="submit" value="keep">
            Keep match
          </ActionButton>
          <ActionButton type="submit" value="cancel-match" variant="primary">
            Cancel match
          </ActionButton>
        </form>
      </dialog>
    </>
  );
}

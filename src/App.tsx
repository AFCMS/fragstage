import { Link, NavLink, Outlet, Route, Routes } from "react-router";

import { Bracket } from "./Bracket.tsx";
import { MatchEditor } from "./MatchEditor.tsx";
import { SteamAccounts } from "./SteamAccounts.tsx";
import { TournamentRoster } from "./TournamentRoster.tsx";
import { useBuilds } from "./use-builds.ts";

const overlays = {
  welcome: "Welcome",
  bracket: "Bracket",
  versus: "Versus",
  game: "Game",
  results: "Results",
  standby: "Standby",
  winner: "Winner",
};

function OrganizerLayout() {
  return (
    <>
      <a className="skip" href="#main">
        Skip to content
      </a>
      <header className="topbar">
        <Link className="wordmark" to="/">
          Fragstage
        </Link>
        <nav aria-label="Organizer">
          <NavLink end to="/">
            Dashboard
          </NavLink>
          <NavLink to="/tournaments">Tournaments</NavLink>
          <NavLink to="/steam-accounts">Steam accounts</NavLink>
          <NavLink to="/bracket">Bracket</NavLink>
          <NavLink to="/match">Configure match</NavLink>
          <NavLink to="/server">CS2 server</NavLink>
          <NavLink to="/production">Broadcast</NavLink>
        </nav>
      </header>
      <main id="main" tabIndex={-1}>
        <Outlet />
      </main>
    </>
  );
}

function Dashboard() {
  const { builds, failed } = useBuilds();
  const latest = builds?.[0];
  return (
    <>
      <h1>Tournament dashboard</h1>
      <div className="rundown">
        <section className="feature">
          <h2>Tournament roster</h2>
          <p>Register everyone once, then select the lineup when you configure a match.</p>
          <Link to="/tournaments">Manage tournaments</Link>
        </section>
        <section className="panel">
          <h2>Server installation</h2>
          <output className="build-status">
            {failed
              ? "Server API unavailable"
              : latest
                ? "Steam build " + latest.buildId
                : builds
                  ? "No dedicated build installed"
                  : "Checking…"}
          </output>
          <Link to="/server">View CS2 builds</Link>
        </section>
      </div>
    </>
  );
}

function ServerBuilds() {
  const { builds, failed } = useBuilds();
  return (
    <>
      <h1>CS2 server</h1>
      <p className="build-status">
        <Link to="/match">Configure a match and start CS2</Link>
      </p>
      <section className="panel">
        <h2>Dedicated installations</h2>
        {failed && <output className="build-status">Could not reach the server API.</output>}
        {!failed && !builds && <output className="build-status">Checking for builds…</output>}
        {builds?.length === 0 && (
          <p>
            Run <code>pnpm cs2:setup</code> on the host to provision a build.
          </p>
        )}
        <ul className="builds">
          {builds?.map((build) => (
            <li key={build.id}>
              <h3>Steam build {build.buildId}</h3>
              <p>{build.reflink ? "Btrfs copy-on-write" : "Full local copy"}</p>
              <dl className="plugins">
                {build.plugins.map(([name, version]) => (
                  <div key={name}>
                    <dt>{name}</dt>
                    <dd>{version}</dd>
                  </div>
                ))}
              </dl>
            </li>
          ))}
        </ul>
      </section>
    </>
  );
}

function Broadcast() {
  return (
    <>
      <h1>Broadcast</h1>
      <section className="panel">
        <h2>OBS Browser Source previews</h2>
        <p>These layouts are not connected to tournament data yet.</p>
        <ul className="overlay-links">
          {Object.entries(overlays).map(([id, title]) => (
            <li key={id}>
              <Link to={"/overlay/" + id}>{title}</Link>
            </li>
          ))}
        </ul>
      </section>
    </>
  );
}

function Overlay({ title }: { title: string }) {
  return (
    <main className="overlay">
      <div className="overlay-title">
        <span>Fragstage</span>
        <h1>{title}</h1>
      </div>
    </main>
  );
}

function App() {
  return (
    <Routes>
      <Route element={<OrganizerLayout />}>
        <Route index element={<Dashboard />} />
        <Route path="tournaments" element={<TournamentRoster />} />
        <Route path="steam-accounts" element={<SteamAccounts />} />
        <Route path="bracket" element={<Bracket />} />
        <Route path="match" element={<MatchEditor />} />
        <Route path="server" element={<ServerBuilds />} />
        <Route path="production" element={<Broadcast />} />
        <Route
          path="*"
          element={
            <>
              <h1>Page not found</h1>
              <Link to="/">Back to dashboard</Link>
            </>
          }
        />
      </Route>
      {Object.entries(overlays).map(([id, title]) => (
        <Route key={id} path={"/overlay/" + id} element={<Overlay title={title} />} />
      ))}
    </Routes>
  );
}

export default App;

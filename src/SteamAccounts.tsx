import type { SubmitEvent } from "react";
import { useState } from "react";

import type { SteamAccount, SteamSettings } from "../shared/steam-accounts.ts";
import { steamAccountSchema, steamSettingsSchema } from "../shared/steam-accounts.ts";
import { ActionButton, InputField, SelectField, SteamIdField } from "./components/controls.tsx";
import { steamAccountsApi, useSteamSettings } from "./use-steam-settings.ts";

function SteamAccountsForm({ initial }: { initial: SteamSettings }) {
  const [draft, setDraft] = useState(initial);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");

  function updateAccount(id: string, patch: Partial<SteamAccount>) {
    setDraft({
      ...draft,
      accounts: draft.accounts.map((account) =>
        account.id === id ? { ...account, ...patch } : account,
      ),
    });
  }

  function removeAccount(id: string) {
    const [first, second] = draft.defaults;
    setDraft({
      ...draft,
      accounts: draft.accounts.filter((account) => account.id !== id),
      defaults: [first === id ? null : first, second === id ? null : second],
    });
  }

  async function save(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const parsed = steamSettingsSchema.safeParse({
      accounts: draft.accounts,
      defaults: draft.defaults,
    });
    if (!parsed.success) {
      setMessage(parsed.error.issues[0]?.message ?? "Check the Steam account fields.");
      return;
    }
    setPending(true);
    setMessage("");
    try {
      const response = await steamAccountsApi.$put({
        json: { revision: draft.revision, settings: parsed.data },
      });
      const body = await response.json();
      if (response.ok && "settings" in body) {
        setDraft(body.settings);
        setMessage("Steam settings saved.");
      } else {
        setMessage(("error" in body && body.error) || "Could not save the Steam settings.");
      }
    } catch {
      setMessage("Could not save the Steam settings. Check the local Hono server before retrying.");
    } finally {
      setPending(false);
    }
  }

  return (
    <form
      className="roster-editor steam-settings"
      method="post"
      action="/api/steam-accounts"
      onSubmit={save}
    >
      <fieldset disabled={pending}>
        <legend className="sr-only">Shared Steam account settings</legend>
        <section className="panel" aria-labelledby="steam-account-list">
          <h2 id="steam-account-list">Shared accounts</h2>
          <p>
            Register the SteamID64 (17 digits) of each account you use to play, once for all
            tournaments.
          </p>
          {draft.accounts.map((account, index) => (
            <div className="roster-row roster-account" key={account.id}>
              <InputField
                label={`Account ${index + 1} label`}
                name={"account-" + account.id}
                value={account.name}
                required
                maxLength={80}
                onChange={(event) => updateAccount(account.id, { name: event.target.value })}
              />
              <SteamIdField
                label={`Account ${index + 1} SteamID64`}
                name={"steam-" + account.id}
                value={account.steamId}
                onChange={(event) => updateAccount(account.id, { steamId: event.target.value })}
              />
              <ActionButton
                aria-label={"Remove account " + (account.name || String(index + 1))}
                onClick={() => removeAccount(account.id)}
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
        <section className="panel" aria-labelledby="steam-station-defaults">
          <h2 id="steam-station-defaults">Default station accounts</h2>
          <p>
            Prefill the first player on each team when you configure a match. You can override
            either account per match.
          </p>
          <div className="match-teams">
            {([0, 1] as const).map((slot) => (
              <SelectField
                key={slot}
                label={`Station ${slot + 1} (Team ${slot + 1})`}
                name={"station-" + slot}
                value={draft.defaults[slot] ?? ""}
                disabled={pending}
                options={[
                  { value: "", label: "No default" },
                  ...draft.accounts
                    .filter(
                      (account) =>
                        account.id === draft.defaults[slot] ||
                        steamAccountSchema.safeParse(account).success,
                    )
                    .map(({ id, name, steamId }) => ({
                      value: id,
                      label: (name || "Steam account") + " · " + steamId.slice(-4),
                      disabled: id === draft.defaults[slot === 0 ? 1 : 0],
                    })),
                ]}
                onChange={(id) => {
                  const defaults = [...draft.defaults] as SteamSettings["defaults"];
                  defaults[slot] = id || null;
                  setDraft({ ...draft, defaults });
                }}
              />
            ))}
          </div>
        </section>
        <div className="roster-actions">
          <ActionButton type="submit" variant="primary">
            {pending ? "Saving…" : "Save Steam settings"}
          </ActionButton>
        </div>
      </fieldset>
      <output className="roster-message">{message}</output>
    </form>
  );
}

export function SteamAccounts() {
  const { settings, failed } = useSteamSettings();
  return (
    <>
      <h1>Steam accounts</h1>
      {failed && <output>Could not load Steam settings from the local Hono server.</output>}
      {!failed && !settings && <output>Loading Steam settings…</output>}
      {settings && <SteamAccountsForm initial={settings} />}
    </>
  );
}

import { describe, expect, test } from "vitest";

import { parseKeyValues, within } from "./steam.ts";

describe("Steam library metadata", () => {
  test("reads nested native library entries and quoted install names", () => {
    const parsed = parseKeyValues(String.raw`"libraryfolders"
      {
        "0" { "path" "/home/player/Steam" "apps" { "730" "70000000000" } }
        "1" { "path" "/mnt/Steam Library" }
      }`);
    expect(parsed).toEqual({
      libraryfolders: {
        "0": { path: "/home/player/Steam", apps: { "730": "70000000000" } },
        "1": { path: "/mnt/Steam Library" },
      },
    });
  });

  test("rejects incomplete metadata", () => {
    expect(() => parseKeyValues('"AppState" { "appid" "730"')).toThrow("Incomplete");
  });

  test("rejects overlapping paths without rejecting similarly named siblings", () => {
    expect(within("/games/Steam", "/games/Steam/steamapps")).toBe(true);
    expect(within("/games/Steam", "/games/Steam Server")).toBe(false);
  });
});

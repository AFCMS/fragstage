import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router";
import { expect, test } from "vitest";

import App from "./App.tsx";

function renderRoute(path: string) {
  return renderToStaticMarkup(
    createElement(MemoryRouter, { initialEntries: [path] }, createElement(App)),
  );
}

test("resolves the server page as organizer navigation", () => {
  const page = renderRoute("/server");
  expect(page).toContain("Dedicated installations");
  expect(page).toContain('aria-label="Organizer"');
});

test("renders a direct overlay URL without organizer controls", () => {
  const page = renderRoute("/overlay/bracket");
  expect(page).toContain("<h1>Bracket</h1>");
  expect(page).not.toContain('aria-label="Organizer"');
});

test("renders the match editor with map, player, JSON and startup controls", () => {
  const page = renderRoute("/match");
  expect(page).toContain("<h1>Configure match</h1>");
  expect(page).toContain("Rounds to win (per map)");
  expect(page).toContain("Map 1");
  expect(page).toContain("Player 1 SteamID64");
  expect(page).toContain("Load match JSON");
  expect(page).toContain("Save match JSON");
  expect(page).toContain("Start CS2");
});

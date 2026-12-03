import assert from "node:assert/strict";
import { test } from "node:test";
import { cardStyleSchema, catalog, templateHtml } from "../../src/modules/reel-studio/reel-catalog.js";
import { fontFaceCss } from "../../src/modules/reel-studio/reel-fonts.js";

test("brand fonts can be picked for a card", () => {
  for (const font of ["montserrat", "playfair", "bebas", "poppins", "oswald"]) assert.ok(cardStyleSchema.safeParse({ font }).success, font);
  assert.match(templateHtml("title-card", { title: "Hi" }, "pop", { font: "bebas" }), /Bebas Neue/);
  const fonts = catalog().fonts;
  assert.ok(fonts.some(f => f.id === "playfair" && f.name));
  assert.ok(catalog().fontFaces.some(f => f.family === "Montserrat" && f.url === "/reel-fonts/Montserrat.ttf"));
});

test("only the fonts a card uses are embedded, as data URLs", () => {
  const css = fontFaceCss(templateHtml("title-card", { title: "Hi" }, "pop", { font: "playfair" }));
  assert.match(css, /font-family:'Playfair Display'/);
  assert.match(css, /src:url\(data:font\/ttf;base64,/);
  assert.doesNotMatch(css, /Montserrat/);
  assert.equal(fontFaceCss(templateHtml("title-card", { title: "Hi" }, "pop")), "");
});

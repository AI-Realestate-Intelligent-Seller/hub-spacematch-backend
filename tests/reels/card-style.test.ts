import assert from "node:assert/strict";
import { after, test } from "node:test";
import { cardStyleSchema, GRAPHIC_TEMPLATES, templateHtml } from "../../src/modules/reel-studio/reel-catalog.js";
import { mapEffects, NO_EFFECTS, parseEffects, zoomFilter } from "../../src/modules/reel-studio/reel-effects.js";
import { effectPicksSchema, resolvePicks } from "../../src/modules/reel-studio/reel-picks.js";

// The app opens Redis when REDIS_URL is set; left open, the test run never ends.
after(async () => (await import("../../src/integrations/cache/redis.js")).closeRedis());

test("a card style sets its colours, font, band and exit on a wrapper layer", () => {
  const html = templateHtml("title-card", { title: "Hi" }, "pop", { font: "serif", bg: "#112233", accent: "#ff8800", text: "#ffffff", position: "top", exit: "slide" });
  assert.match(html, /--bg:#112233/);
  assert.match(html, /--accent:#ff8800/);
  assert.match(html, /DejaVu Serif/);
  assert.match(html, /translateY\(-860px\)/);
  assert.match(html, /--exit:outSlide/);
  assert.equal(templateHtml("title-card", { title: "Hi" }, "pop"), templateHtml("title-card", { title: "Hi" }, "pop", {}), "no style = plain card");
});

test("card style values are checked", () => {
  assert.ok(cardStyleSchema.safeParse({ bg: "#000000", font: "caps", position: "middle", exit: "none" }).success);
  assert.ok(!cardStyleSchema.safeParse({ bg: "red" }).success);
  assert.ok(!cardStyleSchema.safeParse({ font: "comic" }).success);
});

test("new card types render escaped text", () => {
  for (const id of ["kinetic-text", "logo-card", "stat-counter", "social-post", "loop-badge"]) {
    const t = GRAPHIC_TEMPLATES.find(g => g.id === id);
    assert.ok(t, id);
    const html = templateHtml(id, Object.fromEntries(t.fields.map(f => [f.key, "<b>x</b>"])), t.animations[0]!);
    assert.doesNotMatch(html, /<b>x<\/b>/, `${id} escapes`);
  }
  const kinetic = templateHtml("kinetic-text", { text: "Green streets everywhere" }, "pop");
  assert.equal((kinetic.match(/class="kw /g) ?? []).length, 3, "one span per word");
  assert.match(templateHtml("stat-counter", { number: "489", prefix: "$", suffix: "K", label: "Sold" }, "pop"), /--target:489/);
  assert.match(templateHtml("logo-card", { tagline: "Your home team" }, "pop"), /data:image\/png;base64,/);
});

test("picks carry card style, zoom focus and sound volume through to the effects", () => {
  const picks = effectPicksSchema.parse([
    { kind: "graphic", template: "title-card", animation: "pop", fields: { title: "Hi" }, placement: { at: "start" }, style: { position: "top" } },
    { kind: "zoom", style: "push", strength: "medium", focus: "top", placement: { at: "start" } },
    { kind: "sfx", sound: "pop", volume: 1.5, placement: { at: "start" } },
  ]);
  const r = resolvePicks(picks, [{ clip: 0, start: 0, end: 10 }]);
  assert.equal(r.effects.graphics[0]!.style?.position, "top");
  assert.match(r.effects.graphics[0]!.html, /translateY\(-860px\)/);
  assert.equal(r.effects.zooms[0]!.focus, "top");
  assert.equal(r.effects.sfx[0]!.volume, 1.5);
  const saved = parseEffects(JSON.parse(JSON.stringify(r.effects)));
  assert.equal(saved.graphics[0]!.style?.position, "top");
  assert.equal(saved.zooms[0]!.focus, "top");
  assert.equal(saved.sfx[0]!.volume, 1.5);
  const fx = mapEffects(saved, [{ clip: 0, start: 0, end: 10 }]);
  assert.equal(fx.sfx[0]!.volume, 1.5);
  assert.equal(fx.zooms.get(0)![0]!.focus, "top");
});

test("zoom focus moves the zoom's anchor", () => {
  const center = zoomFilter([{ a: 0, b: 2, scale: 1.2, style: "push" }]);
  const top = zoomFilter([{ a: 0, b: 2, scale: 1.2, style: "push", focus: "top" }]);
  assert.notEqual(center, top);
  assert.match(top, /y='0'/);
  assert.equal(NO_EFFECTS.sfx.length, 0);
});

test("GET /reel-studio/catalog/graphic returns the card's real markup without a session", async () => {
  const { createApp } = await import("../../src/app.js");
  const server = createApp().listen(0);
  try {
    const port = (server.address() as import("node:net").AddressInfo).port;
    const q = new URLSearchParams({ template: "kinetic-text", animation: "pop", fields: JSON.stringify({ text: "Big green parks" }), style: JSON.stringify({ position: "middle" }) });
    const res = await fetch(`http://127.0.0.1:${port}/api/v1/reel-studio/catalog/graphic?${q}`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as { html: string };
    assert.match(body.html, /Big/);
    assert.match(body.html, /translateY/);
    const bad = await fetch(`http://127.0.0.1:${port}/api/v1/reel-studio/catalog/graphic?template=nope&animation=pop&fields={}`);
    assert.equal(bad.status, 400);
  } finally {
    server.close();
  }
});

test("a malformed preview query is a 400, not a crash", async () => {
  const { createApp } = await import("../../src/app.js");
  const server = createApp().listen(0);
  try {
    const port = (server.address() as import("node:net").AddressInfo).port;
    const res = await fetch(`http://127.0.0.1:${port}/api/v1/reel-studio/catalog/graphic?template=title-card&animation=pop&fields={oops`);
    assert.equal(res.status, 400);
  } finally {
    server.close();
  }
});

test("a transition too long for its parts is shortened with a note; one with no room is dropped with a note", () => {
  const segs = [{ clip: 0, start: 0, end: 1.5 }, { clip: 0, start: 5, end: 8 }, { clip: 0, start: 10, end: 10.2 }];
  const fx = mapEffects({ ...NO_EFFECTS, transitions: [{ after: 0, type: "fade", duration: 1.2, source: "pick" }, { after: 1, type: "burn", duration: 0.6, source: "pick" }] }, segs);
  assert.equal(fx.joins[0]!.duration, 0.68);
  assert.equal(fx.joins[1], null);
  assert.ok(fx.notes.some(n => /shortened to 0\.7 s/.test(n)), fx.notes.join(" | "));
  assert.ok(fx.notes.some(n => /skipped/.test(n) && /too short/.test(n)), fx.notes.join(" | "));
  const long = mapEffects({ ...NO_EFFECTS, transitions: [{ after: 0, type: "fade", duration: 1.2 }] }, [{ clip: 0, start: 0, end: 5 }, { clip: 0, start: 6, end: 11 }]);
  assert.equal(long.joins[0]!.duration, 1.2);
});

test("the order's automatic headline steps aside when a card opens the reel", async () => {
  const { headlineFits } = await import("../../src/modules/reel-studio/reel-render.js");
  assert.equal(headlineFits([{ start: 0.3, end: 3.3 }]), false);
  assert.equal(headlineFits([{ start: 5, end: 8 }]), true);
  assert.equal(headlineFits([]), true);
});

test("a still stretch that's already in the agent's footage is not a render failure; one the render added is", async () => {
  const { freezes, unexplainedFreezes } = await import("../../src/modules/reel-studio/reel-render.js");
  const log = "lavfi.freezedetect.freeze_start: 20.7\nlavfi.freezedetect.freeze_duration: 3.3\nlavfi.freezedetect.freeze_end: 24";
  assert.deepEqual(freezes(log), [[20.7, 24]]);
  assert.deepEqual(freezes("lavfi.freezedetect.freeze_start: 30.5\n"), [[30.5, Infinity]]);
  assert.deepEqual(unexplainedFreezes([[20.9, 24]], [[20.7, 24]]), []);
  assert.deepEqual(unexplainedFreezes([[5, 9]], [[20.7, 24]]), [[5, 9]]);
  assert.deepEqual(unexplainedFreezes([[20, 26]], [[20.7, 24]]), [[20, 26]], "mostly new stillness still fails");
});

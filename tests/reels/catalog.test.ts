import assert from "node:assert/strict";
import { after, test } from "node:test";
import { catalog, GRAPHIC_TEMPLATES, templateHtml, TRANSITION_GROUPS, ZOOM_SCALE } from "../../src/modules/reel-studio/reel-catalog.js";
import { parseEffects } from "../../src/modules/reel-studio/reel-effects.js";
import { TRANSITIONS } from "../../src/modules/reel-studio/reel.model.js";

const KIT = new Set("card light lower-third name role title big body small accent pill row steps arrow icon bar in-up in-left in-right pop d1 d2 d3 d4 kinetic kw shine-wrap shine stat count avatar likes badge bounce".split(" "));

// The app opens Redis when REDIS_URL is set; left open, the test run never ends.
after(async () => (await import("../../src/integrations/cache/redis.js")).closeRedis());

test("every template renders its sample with only kit classes and no script", () => {
  for (const t of GRAPHIC_TEMPLATES) {
    for (const animation of t.animations) {
      const html = templateHtml(t.id, t.sample, animation);
      assert.doesNotMatch(html, /<script/i, t.id);
      assert.doesNotMatch(html, /\son\w+=/i, t.id);
      assert.match(html, /position:absolute/, t.id);
      for (const [, cls] of html.matchAll(/class="([^"]*)"/g)) {
        for (const token of cls!.split(/\s+/).filter(Boolean)) assert.ok(KIT.has(token), `${t.id}: unknown class ${token}`);
      }
    }
  }
});

test("field text is escaped", () => {
  const html = templateHtml("title-card", { title: "<img src=x onerror=1>" }, "pop");
  assert.match(html, /&lt;img/);
  assert.doesNotMatch(html, /<img/);
});

test("catalog sample html keeps placeholders", () => {
  assert.match(catalog().graphics.find(g => g.id === "title-card")!.sampleHtml, /\{\{title\}\}/);
});

test("unknown template throws", () => {
  assert.throws(() => templateHtml("nope", {}, "pop"), /Unknown graphic template/);
});

test("transition groups cover every transition once", () => {
  assert.deepEqual(TRANSITION_GROUPS.flatMap(g => g.items.map(i => i.type)).sort(), [...TRANSITIONS].sort());
});

test("zoom strengths", () => {
  assert.deepEqual(ZOOM_SCALE, { subtle: 1.08, medium: 1.15, strong: 1.25 });
});

test("parseEffects keeps provenance", () => {
  const g = parseEffects({ graphics: [{ clip: 0, start: 1, end: 3, label: "x", html: "<div></div>", source: "pick", template: "title-card", animation: "pop", fields: { title: "Hi" } }] }).graphics[0]!;
  assert.equal(g.source, "pick");
  assert.equal(g.template, "title-card");
  assert.deepEqual(g.fields, { title: "Hi" });
});

test("GET /reel-studio/catalog needs no session lookup and is cacheable", async () => {
  const { createApp } = await import("../../src/app.js");
  const server = createApp().listen(0);
  try {
    const port = (server.address() as import("node:net").AddressInfo).port;
    const res = await fetch(`http://127.0.0.1:${port}/api/v1/reel-studio/catalog`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get("cache-control") ?? "", /max-age=\d+/);
    assert.ok(((await res.json()) as { graphics: unknown[] }).graphics.length > 0);
  } finally {
    server.close();
  }
});

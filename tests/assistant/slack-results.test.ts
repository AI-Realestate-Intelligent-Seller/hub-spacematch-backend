import assert from "node:assert/strict";
import { test } from "node:test";
import { config } from "../../src/config/index.js";
import { dmResult, resultBlocks } from "../../src/modules/slack/slack.results.js";

const notice = { title: "Your CMA is ready: 1 <A> St", buttons: [{ label: "Open the PDF", url: "/api/v1/cma-reports/r1/pdf?view=1" }] };

test("the message has full links and safe text", () => {
  const [text, actions] = resultBlocks(notice) as any[];
  assert.match(text.text.text, /1 &lt;A&gt; St/);
  assert.equal(actions.elements[0].url, `${config.appUrl}/api/v1/cma-reports/r1/pdf?view=1`);
});

test("muted people get nothing, and a Slack problem never throws", async t => {
  const was = config.slack.results;
  (config.slack as { results: boolean }).results = true;
  t.after(() => void ((config.slack as { results: boolean }).results = was));
  const sent: string[] = [];
  const dm = async (to: string) => (sent.push(to), { ok: true as const });
  assert.equal(await dmResult("A@x.com", "cma", notice, { dm, muted: async () => new Set() }), true);
  assert.equal(await dmResult("a@x.com", "cma", notice, { dm, muted: async () => new Set(["a@x.com"]) }), false);
  assert.equal(await dmResult("a@x.com", "cma", notice, { dm: async () => { throw new Error("down"); }, muted: async () => new Set() }), false);
  assert.deepEqual(sent, ["a@x.com"]);
});

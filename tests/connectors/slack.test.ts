// Slack request signing (npm run test:connectors): the check every Slack call must pass.
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";
import { validSlackSignature } from "../../src/modules/slack/slack.routes.js";

test("Slack signatures: valid, tampered, wrong secret, too old", () => {
  const secret = "8f742231b10e8888abcd99yyyzzz85a5";
  const body = Buffer.from('{"type":"url_verification","challenge":"abc"}');
  const now = 1_765_700_000_000;
  const ts = String(now / 1000);
  const sig = `v0=${createHmac("sha256", secret).update(`v0:${ts}:${body}`).digest("hex")}`;
  assert.equal(validSlackSignature(secret, body, ts, sig, now), true);
  assert.equal(validSlackSignature(secret, Buffer.from(`${body} `), ts, sig, now), false);
  assert.equal(validSlackSignature("other", body, ts, sig, now), false);
  assert.equal(validSlackSignature(secret, body, ts, sig, now + 6 * 60_000), false);
  assert.equal(validSlackSignature(secret, body, undefined, sig, now), false);
});

test("Slack replies: what short answers mean, mentions removed, the plan as Slack text", async () => {
  const { intentOf, planMrkdwn, stripMentions } = await import("../../src/modules/slack/slack.flow.js");
  for (const yes of ["ok build", "Build it", "OK, build it!", "go ahead", "yes", "ship it", "👍"]) assert.equal(intentOf(yes), "build", yes);
  for (const no of ["cancel", "Never mind.", "don't build it"]) assert.equal(intentOf(no), "cancel", no);
  assert.equal(intentOf("try again"), "retry");
  assert.equal(intentOf("approve it"), "approve");
  assert.equal(intentOf("I approve"), "approve");
  assert.equal(intentOf("don't approve yet"), null);
  for (const r of ["reject", "Reject it.", "discard it"]) assert.equal(intentOf(r), "reject", r);
  assert.equal(intentOf("build it but put the button on the left"), null);
  assert.equal(intentOf("yes, and also add a filter for agents"), null);
  assert.equal(stripMentions("<@U012AB3CD> add a  filter <@U999|bob>"), "add a filter");

  const [text, ...rest] = planMrkdwn("What you'll get:\n- A <filter> & more\n\nSize:\n- small");
  assert.equal(rest.length, 0);
  assert.match(text!, /^\*What you'll get\*\n•  A &lt;filter&gt; &amp; more/);
  assert.match(text!, /\*Size\*\n•  small$/);
  const long = planMrkdwn(Array.from({ length: 400 }, (_, i) => `- point number ${i} of a very long plan`).join("\n"));
  assert.ok(long.length > 1 && long.every(p => p.length <= 3000));
});

// npm run test:kohda-connect — the Coding desk's Slack messages through standalone Kohda's bot (pure).
import assert from "node:assert/strict";
import { test } from "node:test";
import { askButton, planBlocks, questionsIn } from "../../src/modules/slack/slack.flow.js";
import { currentToken, kohdaTeam, viaKohda, withTeam } from "../../src/modules/slack/slack.team.js";
import type { SlackThread } from "../../src/modules/slack/slack.model.js";

const PLAN = "What you'll get:\n- Reminders\n**Questions:**\n- Email or text?\n- What time,\n  and for whom?\nAssumptions:\n- Email";
type Button = { action_id: string; text: { text: string }; value: string; style?: string };
const buttons = (teamId: string | null, plan: string) =>
  (planBlocks({ id: "row1", title: "Remind clients", teamId, repo: null } as SlackThread, plan, 5).at(-1) as { elements: Button[] }).elements;

test("the plan's questions, as the Hub's plan box reads them", () => {
  assert.deepEqual(questionsIn(PLAN), ["Email or text?", "What time, and for whom?"]);
  assert.deepEqual(questionsIn("Questions: None.\nSize: small"), []);
  assert.deepEqual(questionsIn("Questions:\n- No questions at this time.\nSize:\n- small"), []);
});

test("popup buttons only where Kohda's bot is; the older bot's plan is as before", () => {
  assert.deepEqual(buttons("T123", PLAN).map(b => b.text.text), ["Build it", "Cancel"]);
  const [answer, build, change, cancel] = buttons(kohdaTeam("T123"), PLAN) as [Button, Button, Button, Button];
  assert.deepEqual([answer, build, change, cancel].map(b => b.text.text), ["Answer its questions", "Build with its assumptions", "Change the plan", "Cancel"]);
  assert.deepEqual(JSON.parse(answer.value), { t: "row1", q: ["Email or text?", "What time, and for whom?"] });
  assert.deepEqual([answer.style, build.style, build.value], ["primary", undefined, "row1"]);
  assert.deepEqual(buttons(kohdaTeam("T123"), "Questions:\n- None").map(b => b.text.text), ["Build it", "Change the plan", "Cancel"]);
});

test("only admins connect their own Slack", async () => {
  const { connectMySlack } = await import("../../src/modules/kohda-connect/kohda-connect.service.js");
  for (const role of ["broker", "ops", "agent"] as const) {
    await assert.rejects(connectMySlack({ id: "u", email: "a@example.com", name: "A", role }), /Only admins can connect Slack/);
  }
});

test("long questions still fit on a Slack button", () => {
  const q = Array.from({ length: 8 }, (_, i) => `${i} ${'"why" '.repeat(200)}`);
  const value = askButton("answers", "Answer", { t: "row1", q }).value as string;
  assert.ok(value.length <= 2000 && JSON.parse(value).q.length === 8, String(value.length));
});

test("a workspace of Kohda's bot never uses the older bot's token", async () => {
  assert.equal(viaKohda(kohdaTeam("T123")), "T123");
  assert.equal(viaKohda("T123"), null);
  assert.equal(viaKohda(null), null);
  assert.equal(await withTeam(kohdaTeam("T123"), currentToken), null);
});

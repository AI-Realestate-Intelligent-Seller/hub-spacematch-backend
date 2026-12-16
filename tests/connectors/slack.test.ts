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

test("Slack chat: which way a message goes, Kohda's Markdown as Slack text, its buttons, elapsed time", async () => {
  const { kindOf, stripPrefix, toMrkdwn, answerBlocks } = await import("../../src/modules/slack/slack.chat.js");
  const { since } = await import("../../src/modules/slack/slack.flow.js");
  // The prefixes decide without asking Gemini.
  assert.equal(await kindOf("feature: a filter for agents on the leads page"), "code");
  assert.equal(await kindOf("Bug - the save button does nothing"), "code");
  assert.equal(await kindOf("ask: summarize my emails from the last 2 days"), "chat");
  assert.equal(stripPrefix("ask: summarize my emails"), "summarize my emails");
  assert.equal(stripPrefix("feature: add a filter"), "add a filter");

  assert.equal(toMrkdwn("## Today\n**3 new** leads, see [the list](https://x.test/a?b=1&c=2)\n- one\n- two"),
    "*Today*\n*3 new* leads, see <https://x.test/a?b=1&c=2|the list>\n•  one\n•  two");
  assert.equal(toMrkdwn("a <b> & c"), "a &lt;b&gt; &amp; c");
  assert.equal(toMrkdwn("*soon* and **now**, `a**b`"), "_soon_ and *now*, `a**b`");
  assert.equal(toMrkdwn("| Room | Size |\n|---|---|\n| **Kitchen** | 12x14 |"), "```Room     Size\nKitchen  12x14```");
  const steps = toMrkdwn("### Steps\n1. Open [the page](/listings)");
  assert.ok(steps.startsWith("*Steps*\n1. Open <") && steps.endsWith("/listings|the page>"), steps);

  const blocks = answerBlocks({ id: "row1" }, {
    role: "assistant", text: "Done", steps: [],
    sources: [{ title: "Zillow", url: "https://zillow.com/x" }],
    buttons: [{ label: "Yes", kind: "reply", value: "yes please" }, { label: "Open", kind: "open", value: "/listings" }, { label: "Phone", kind: "copy", value: "555" }],
  }) as { type: string; elements?: { action_id?: string; value?: string; url?: string }[] }[];
  const actions = blocks.find(b => b.type === "actions")!.elements!;
  assert.deepEqual(JSON.parse(actions[0]!.value!), { t: "row1", v: "yes please" });
  assert.match(actions[1]!.url!, /\/listings$/);
  assert.equal(blocks.filter(b => b.type === "context").length, 2);
  const long = answerBlocks({ id: "r" }, { role: "assistant", text: Array.from({ length: 300 }, (_, i) => `Line ${i} of a long answer`).join("\n"), steps: [] }) as { text?: { text: string } }[];
  assert.ok(long.length > 1 && long.every(b => (b.text?.text.length ?? 0) <= 3000));

  const t0 = new Date(0);
  assert.equal(since(t0, 4 * 60_000), "4 min");
  assert.equal(since(t0, 65 * 60_000), "1 h 05 min");
});

test("Slack chat, polished: real tables, divider lines, buttons in rows, the approval card and its stamp", async () => {
  const { textBlocks, answerBlocks, pendingBlocks, decidedBlocks } = await import("../../src/modules/slack/slack.chat.js");
  type B = { type: string; rows?: { text: string }[][]; text?: { text: string }; fields?: { text: string }[]; elements?: Record<string, unknown>[] };
  const md = "Here you go\n\n---\n\n| Room | Size |\n|---|---|\n| **Kitchen** | 12x14 |\n| Bath | |\n\nAnd more\n\n| A | B |\n|---|---|\n| 1 | 2 |\n\n```\n---\n```";
  const rich = textBlocks(md) as B[];
  assert.deepEqual(rich.map(b => b.type), ["section", "divider", "table", "section"]);
  const table = rich.find(b => b.type === "table")!;
  assert.deepEqual(table.rows!.map(r => r.map(c => c.text)), [["Room", "Size"], ["Kitchen", "12x14"], ["Bath", "–"]]);
  // Only one table a message: the second stays aligned text; "---" inside code stays code.
  assert.match(rich[3]!.text!.text, /```A\s+B\n1\s+2```/);
  assert.match(rich[3]!.text!.text, /```---```/);
  // Plain: what Slack always takes.
  assert.ok((textBlocks(md, false) as B[]).every(b => b.type === "section"));

  const many = answerBlocks({ id: "r" }, { role: "assistant", text: "Pick", steps: [],
    buttons: Array.from({ length: 7 }, (_, i) => ({ label: `B${i}`, kind: "reply" as const, value: `v${i}` })) }) as B[];
  const rows = many.filter(b => b.type === "actions");
  assert.deepEqual(rows.map(r => r.elements!.length), [5, 2]);
  assert.equal(rows[0]!.elements![0]!.style, "primary");
  assert.equal(rows[0]!.elements![1]!.style, undefined);

  const card = pendingBlocks({ id: "row9" }, [{ id: "p", label: "Update the listing", summary: "Price to $450,000", fields: [["Listing", "12 Oak St"], ["Price", "$450,000"]] }]) as B[];
  assert.equal(card[0]!.type, "header");
  assert.deepEqual(card.find(b => b.fields)!.fields!.map(f => f.text), ["*Listing*\n12 Oak St", "*Price*\n$450,000"]);
  const buttons = card.find(b => b.type === "actions")!.elements!;
  assert.deepEqual(buttons.map(b => [b.action_id, b.style ?? null, b.value]), [["kohda_confirm", "primary", "row9"], ["kohda_cancel", null, "row9"]]);
  assert.equal(buttons[0]!.confirm, undefined);
  const risky = pendingBlocks({ id: "r" }, [{ id: "p", label: "Delete the lead", summary: "Jane Doe", fields: [] }]) as B[];
  const red = risky.find(b => b.type === "actions")!.elements![0]!;
  assert.equal(red.style, "danger");
  assert.ok(red.confirm);

  const stamped = decidedBlocks(card, ":white_check_mark: Approved by *Sam*") as B[];
  assert.ok(!stamped.some(b => b.type === "actions"));
  assert.equal(stamped.at(-1)!.type, "context");
  assert.ok(stamped.some(b => b.fields));
});

test("Add to Slack: the signed state, the scopes in the manifest, welcome texts, one token per workspace", async () => {
  const { readFileSync } = await import("node:fs");
  const { BOT_SCOPES, checkState, signState, welcomeText } = await import("../../src/modules/slack/slack.workspaces.js");
  const { currentTeam, withTeam } = await import("../../src/modules/slack/slack.team.js");
  const { config } = await import("../../src/config/index.js");

  // The state is signed with AUTH_SECRET, which test machines don't have.
  config.auth.secret ??= "test-auth-secret-for-slack-state";
  const state = signState("user-1");
  assert.equal(checkState(state, "user-1"), true);
  assert.equal(checkState(state, "user-2"), false); // another admin's callback
  assert.equal(checkState(state, "user-1", Date.now() + 11 * 60_000), false); // too late
  assert.equal(checkState(`${state.split(".")[0]}.forged`, "user-1"), false);
  assert.equal(checkState(undefined, "user-1"), false);

  // The manifest people paste into Slack asks for exactly the scopes the install link asks for.
  const manifest = readFileSync(new URL("../../docs/slack-app-manifest.yml", import.meta.url), "utf8");
  const bot = manifest.split("bot:")[1]!.split("settings:")[0]!.match(/- ([a-z.:_]+)/g)!.map(s => s.slice(2));
  assert.deepEqual([...bot].sort(), [...BOT_SCOPES].sort());
  for (const e of ["channel_created", "app_mention", "message.im", "app_uninstalled", "tokens_revoked"]) assert.match(manifest, new RegExp(`- ${e}\\n`));

  assert.match(welcomeText("admin", "Michael"), /^Hi Michael.*feature:/s);
  assert.doesNotMatch(welcomeText("agent", "Sam"), /feature:/);

  // Work for one workspace sees that workspace, nested work its own, and nothing leaks out.
  assert.equal(currentTeam(), null);
  await withTeam("T111", async () => {
    assert.equal(currentTeam(), "T111");
    await withTeam("T222", async () => assert.equal(currentTeam(), "T222"));
    await Promise.all([1, 2].map(async () => { await new Promise(r => setTimeout(r, 5)); assert.equal(currentTeam(), "T111"); }));
  });
  assert.equal(currentTeam(), null);
});

test("slack: answers only when mentioned in channels (threads too), and every message in a DM", async () => {
  const { isForMe } = await import("../../src/modules/slack/slack.flow.js");
  assert.equal(isForMe({ type: "app_mention" }), true); // @mention in a channel or a channel thread
  assert.equal(isForMe({ type: "message", channel_type: "channel" }), false); // plain reply in a channel thread
  assert.equal(isForMe({ type: "message", channel_type: "group" }), false); // private channel
  assert.equal(isForMe({ type: "message", channel_type: "im" }), true); // DM, mentioned or not
  assert.equal(isForMe({ type: "app_mention", channel_type: "im" }), false); // never twice in a DM
  assert.equal(isForMe({ type: "reaction_added" }), false);
});

test("Slack channel eligibility excludes private, archived, joined, external and incomplete channels", async () => {
  const { eligible } = await import("../../src/modules/slack/slack.channels.js");
  const channel = { id: "C123", is_channel: true, is_private: false, is_archived: false, is_ext_shared: false, is_pending_ext_shared: false };
  assert.equal(eligible(channel), true);
  for (const key of ["is_private", "is_archived", "is_member", "is_ext_shared", "is_pending_ext_shared"]) {
    assert.equal(eligible({ ...channel, [key]: true }), false, key);
  }
  assert.equal(eligible({ ...channel, pending_connected_team_ids: ["T999"] }), false);
  assert.equal(eligible({ id: "C123" }), false);
});

test("Slack auto-join verifies token workspace, checks channel metadata and paginates dry runs", async t => {
  const { channelCreated, syncChannels } = await import("../../src/modules/slack/slack.channels.js");
  const { currentTeam } = await import("../../src/modules/slack/slack.team.js");
  const calls: string[] = [];
  const channel = { id: "C123", is_channel: true, is_private: false, is_archived: false, is_ext_shared: false, is_pending_ext_shared: false };
  const lookup = async () => "test-token";
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    const method = url.split("/").pop()!;
    calls.push(method);
    assert.equal(new Headers(init.headers).get("Authorization"), "Bearer test-token");
    if (method === "auth.test") return Response.json({ ok: true, team_id: "T123" });
    if (method === "conversations.list") return String(init.body).includes("cursor=next")
      ? Response.json({ ok: true, channels: [channel] })
      : Response.json({ ok: true, channels: [], response_metadata: { next_cursor: "next" } });
    if (method === "conversations.info") return Response.json({ ok: true, channel });
    assert.deepEqual(JSON.parse(String(init.body)), { channel: "C123" });
    return Response.json({ ok: true });
  });
  await assert.rejects(channelCreated("T999", "C123", lookup), /verification failed/);
  assert.deepEqual(calls.splice(0), ["auth.test"]);
  await channelCreated("T123", "C123", async () => {
    assert.equal(currentTeam(), "T123");
    return lookup();
  });
  assert.deepEqual(calls.splice(0), ["auth.test", "conversations.info", "conversations.join"]);
  assert.deepEqual(await syncChannels("T123", false, lookup), ["C123"]);
  assert.deepEqual(calls, ["auth.test", "conversations.list", "conversations.list"]);
});

// One-time connect links: the checks that happen before anything is stored (no database needed).
import assert from "node:assert/strict";
import { test } from "node:test";
import { create } from "../../src/modules/connect-links/connect-link.service.js";

const agent = { id: "u1", email: "agent@example.com", name: "Agent", role: "agent" as const };

test("a Gmail connect link is never made from a shared Slack channel", async () => {
  await assert.rejects(create(agent, "google-mail", { channel: "slack_channel" }, "listing1"), (e: Error & { status?: number }) => {
    assert.equal(e.status, 403);
    assert.match(e.message, /shared Slack channel/);
    assert.match(e.message, /Email seller/);
    return true;
  });
});

test("guests can't get a Gmail connect link", async () => {
  await assert.rejects(create({ ...agent, role: "guest" }, "google-mail", { channel: "slack_dm" }, "listing1"), (e: Error & { status?: number }) => e.status === 403);
});

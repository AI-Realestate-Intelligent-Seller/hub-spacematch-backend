// One-click Coding desk previews (npm run test:coding): the sign-in ticket and where it may send you.
import assert from "node:assert/strict";
import { test } from "node:test";
import { makeTicket, readTicket, safePath } from "../../src/modules/coding/coding.preview.js";

test("preview tickets: genuine, tampered, expired, other branch, other secret", () => {
  const now = 1_765_700_000_000;
  const ticket = makeTicket({ email: "admin@example.com", name: "Ada", branch: "desk/8" }, "s3cret", now);
  assert.equal(readTicket(ticket, "s3cret", "desk/8", now + 60_000)?.email, "admin@example.com");
  assert.equal(readTicket(ticket, "s3cret", undefined, now)?.branch, "desk/8"); // branch unknown: still checked by time and signature
  assert.equal(readTicket(ticket, "s3cret", "desk/9", now), null); // another task's preview
  assert.equal(readTicket(ticket, "other", "desk/8", now), null);
  assert.equal(readTicket(ticket, "s3cret", "desk/8", now + 6 * 60_000), null); // 5 minutes only
  const [body, mac] = ticket.split(".");
  const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(body!, "base64url").toString()), email: "evil@example.com" })).toString("base64url");
  assert.equal(readTicket(`${forged}.${mac}`, "s3cret", "desk/8", now), null);
  assert.equal(readTicket("garbage", "s3cret", "desk/8", now), null);
  assert.equal(readTicket(ticket, "", "desk/8", now), null);
});

test("preview landing: only pages on the same site", () => {
  assert.equal(safePath("/admin-panel/coding"), "/admin-panel/coding");
  assert.equal(safePath("/"), "/");
  for (const bad of ["//evil.com", "https://evil.com", "/\\evil.com", "javascript:alert(1)", undefined, 5]) assert.equal(safePath(bad), "/admin-panel");
});

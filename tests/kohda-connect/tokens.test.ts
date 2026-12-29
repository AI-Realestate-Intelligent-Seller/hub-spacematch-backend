// npm run test:kohda-connect — the signed values and the app pack (pure).
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";
import { signUser, validKohdaSignature } from "../../src/modules/kohda-connect/kohda-connect.tokens.js";
import { pack } from "../../src/modules/kohda-connect/pack.generated.js";

test("the person's token is a 10-minute HS256 JWT for this panel", () => {
  const token = signUser("s3cret", "pnl_1", { id: "u1", name: "Ana", email: "Ana@Example.com", role: "agent" }, 1_000_000);
  const [head, body, mac] = token.split(".") as [string, string, string];
  assert.equal(mac, createHmac("sha256", "s3cret").update(`${head}.${body}`).digest("base64url"));
  assert.deepEqual(JSON.parse(Buffer.from(head, "base64url").toString()), { alg: "HS256", typ: "JWT" });
  assert.deepEqual(JSON.parse(Buffer.from(body, "base64url").toString()),
    { sub: "u1", name: "Ana", email: "ana@example.com", role: "agent", aud: "pnl_1", iat: 1000, exp: 1600 });
});

test("the pack has every skill; of the older chat it only uses images, audio and file uploads", () => {
  assert.ok(Object.keys(pack.skills).length > 25 && pack.skills["listings.md"] && pack.skills["reels.md"]);
  const own = Object.values(pack.skills).flatMap((text) => text.match(/^\s+- \w+ \/assistant\S*/gm) ?? []).map((line) => line.trim());
  assert.deepEqual(own.sort(), ["- POST /assistant/audio", "- POST /assistant/images"]);
  assert.match(pack.agent, /^ {2}speak: \/assistant\/speak\b/m);
  assert.match(pack.agent, /^ {2}handoff: true\b/m);
  assert.match(pack.agent, /^ {2}uploads: \/assistant\/uploads\b/m);
});

test("Kohda's server signature: this exact value comes from kohda/src/kohda/panel/remote.py sign()", () => {
  const sig = "277387b77f99d4a65f6554f2d4a55b84f95f59d634a80766b05561ba6717c5f8";
  const raw = Buffer.from('{"emails":[]}');
  assert.ok(validKohdaSignature("s3cret", "people", raw, "1000", sig, 1_000_000));
  assert.ok(!validKohdaSignature("s3cret", "session", raw, "1000", sig, 1_000_000)); // another path
  assert.ok(!validKohdaSignature("s3cret", "people", Buffer.from("{}"), "1000", sig, 1_000_000));
  assert.ok(!validKohdaSignature("s3cret", "people", raw, "1000", sig, 1_400_000)); // too old
});

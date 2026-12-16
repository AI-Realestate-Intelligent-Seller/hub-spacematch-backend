// npm run test:drive — where each person's Agent Videos folder goes (pure).
import assert from "node:assert/strict";
import { test } from "node:test";
import { folderAccess, underBroker, type FolderPerson } from "../../src/modules/drive/drive.folders.js";

const broker: FolderPerson = { role: "broker", status: "active", brokerId: null, brokerStatus: null };
const agent = (over: Partial<FolderPerson> = {}): FolderPerson => ({ role: "agent", status: "active", brokerId: "b1", brokerStatus: "active", ...over });

test("an agent whose broker link is accepted goes inside the broker's folder", () => {
  assert.equal(underBroker(agent(), broker), true);
});

test("no broker, a pending link, or a broker who isn't an active broker → straight under Agent Videos", () => {
  assert.equal(underBroker(agent({ brokerId: null, brokerStatus: null }), null), false);
  assert.equal(underBroker(agent({ brokerStatus: "pending" }), broker), false);
  assert.equal(underBroker(agent(), { ...broker, status: "removed" }), false);
  assert.equal(underBroker(agent(), { ...broker, role: "agent" }), false);
  assert.equal(underBroker(agent(), undefined), false);
});

test("a broker's own folder is never nested", () => {
  assert.equal(underBroker({ ...broker, brokerId: "b2", brokerStatus: "active" }, broker), false);
});

test("brokers view their folder (and their agents' inside it); everyone else edits their own", () => {
  assert.equal(folderAccess({ role: "broker" }), "reader");
  assert.equal(folderAccess({ role: "agent" }), "writer");
  assert.equal(folderAccess({ role: "admin" }), "writer");
});

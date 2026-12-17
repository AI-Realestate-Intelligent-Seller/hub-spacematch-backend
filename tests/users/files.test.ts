import assert from "node:assert/strict";
import { test } from "node:test";
import { deletePrefix } from "../../src/integrations/storage/storage.client.js";
import { deleteUserFiles, userFolders } from "../../src/modules/users/user.files.js";

test("a person's own folders are all under their id", () => {
  const id = "3f6c2a10-1111-4222-8333-444455556666";
  const folders = userFolders(id);
  assert.deepEqual(folders, [`headshots/${id}/`, `chat-uploads/${id}/`, `documents/${id}/`, `cma-uploads/${id}/`]);
  for (const f of folders) assert.ok(f.endsWith(`/${id}/`));
});

// Both refusals happen before any storage or database call.
test("only a folder path is ever deleted, never the whole bucket or a bare name", async () => {
  for (const bad of ["", "/", "a/", "headshots", "headshots/abc"]) {
    await assert.rejects(deletePrefix(bad), /Refusing to delete/);
  }
});

test("an empty or odd user id deletes nothing", async () => {
  for (const id of ["", "abc", "../x", "a/b/c/d"]) {
    await assert.rejects(deleteUserFiles({ id, email: "x@example.com" }), /Unexpected user id/);
  }
});

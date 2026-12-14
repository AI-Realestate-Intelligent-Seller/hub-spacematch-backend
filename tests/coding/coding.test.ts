// npm run test:coding — the Coding desk without keys: the AI's hand-over script on real git repos, what it may touch,
// the progress lines, and that previews never see live settings.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { previewValues } from "../../src/config/env.js";
import { eventLine, planFileName, planLine, planRequest, SUBMIT_SCRIPT, taskText } from "../../src/modules/coding/coding.agent.js";
import { previewAddress } from "../../src/modules/coding/coding.github.js";
import { isForbidden } from "../../src/modules/coding/coding.service.js";

function machine() {
  const root = mkdtempSync(join(tmpdir(), "desk-"));
  const git = (dir: string, ...args: string[]) => execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@t", ...args]).toString().trim();
  for (const repo of ["frontend", "backend"]) {
    const origin = join(root, `${repo}-origin`);
    mkdirSync(origin);
    git(origin, "init", "-q", "-b", "main");
    writeFileSync(join(origin, "a.txt"), "one\n");
    writeFileSync(join(origin, "old.txt"), "bye\n");
    git(origin, "add", "-A");
    git(origin, "commit", "-qm", "start");
    execFileSync("git", ["clone", "-q", origin, join(root, "workspace", repo)]);
  }
  const script = join(root, "submit.py");
  writeFileSync(script, SUBMIT_SCRIPT.replaceAll("/workspace/", `${root}/workspace/`).replace("/mnt/session/outputs", `${root}/outputs`));
  writeFileSync(join(root, "summary.md"), "Done.");
  return {
    root, git,
    work: (repo: string) => join(root, "workspace", repo),
    submit: () => spawnSync("python3", [script, join(root, "summary.md")], { encoding: "utf8" }),
    result: () => JSON.parse(readFileSync(join(root, "outputs", readdirSync(join(root, "outputs")).sort().at(-1)!), "utf8")),
    clean: () => rmSync(root, { recursive: true }),
  };
}

test("submit.py hands over added, changed, deleted and binary files against main", () => {
  const m = machine();
  try {
    assert.match(m.submit().stderr, /Nothing was changed/);
    const web = m.work("frontend");
    writeFileSync(join(web, "a.txt"), "two ✓\n");
    writeFileSync(join(web, "ünï code.bin"), Buffer.from([0, 255, 10]));
    rmSync(join(web, "old.txt"));
    const r = m.submit();
    assert.equal(r.status, 0, r.stderr);
    const out = m.result();
    assert.equal(out.summary, "Done.");
    assert.deepEqual(out.repos.backend.files, []);
    assert.equal(out.repos.frontend.base, m.git(join(m.root, "frontend-origin"), "rev-parse", "main"));
    const files = Object.fromEntries(out.repos.frontend.files.map((f: { path: string }) => [f.path, f]));
    assert.equal(Buffer.from(files["a.txt"].content, "base64").toString(), "two ✓\n");
    assert.deepEqual([...Buffer.from(files["ünï code.bin"].content, "base64")], [0, 255, 10]);
    assert.equal(files["old.txt"].status, "deleted");
  } finally { m.clean(); }
});

test("submit.py after merging a newer main reports only the task's own changes", () => {
  const m = machine();
  try {
    const origin = join(m.root, "backend-origin");
    writeFileSync(join(m.work("backend"), "mine.txt"), "mine\n");
    assert.equal(m.submit().status, 0);
    writeFileSync(join(origin, "theirs.txt"), "theirs\n");
    m.git(origin, "add", "-A");
    m.git(origin, "commit", "-qm", "someone else");
    m.git(m.work("backend"), "fetch", "-q", "origin", "main:refs/remotes/origin/main");
    m.git(m.work("backend"), "merge", "-q", "origin/main", "-m", "merge");
    assert.equal(m.submit().status, 0);
    const { base, files } = m.result().repos.backend;
    assert.equal(base, m.git(origin, "rev-parse", "main"));
    assert.deepEqual(files.map((f: { path: string }) => f.path), ["mine.txt"]);
  } finally { m.clean(); }
});

test("submit.py refuses workflow and settings files", () => {
  const m = machine();
  try {
    writeFileSync(join(m.work("backend"), ".env.example"), "NEW=\n");
    assert.equal(m.submit().status, 0);
    writeFileSync(join(m.work("backend"), "vercel.json"), "{}");
    assert.match(m.submit().stderr, /vercel.json must not be changed/);
  } finally { m.clean(); }
});

test("the Hub refuses the same files by itself", () => {
  for (const p of [".github/workflows/ci.yml", "vercel.json", "vercel.ts", ".env", ".env.local", "../x", "/etc/passwd", "a/../../b", ".git/config", "a//b", ".GitHub/x"]) assert.equal(isForbidden(p), true, p);
  for (const p of ["src/app.ts", ".env.example", "src/vercel.json.ts", ".gitignore", "docs/a b.md"]) assert.equal(isForbidden(p), false, p);
});

test("a preview sees only PREVIEW_ settings", () => {
  const v = previewValues({
    DATABASE_URL: "postgres://live", STRIPE_SECRET_KEY: "live", SMTP_PASS: "live", AUTH_SECRET: "live", CRON_SECRET: "live",
    PREVIEW_DATABASE_URL: "postgres://test", VERCEL_BRANCH_URL: "api-git-desk-1.vercel.app",
  });
  assert.equal(v.DATABASE_URL, "postgres://test");
  assert.equal(v.API_URL, "https://api-git-desk-1.vercel.app");
  assert.ok(v.AUTH_SECRET!.length >= 32);
  assert.ok(!JSON.stringify(v).includes("live"));
});

test("preview addresses follow Vercel's rule, also when they are too long", () => {
  const team = "linchpinglobaldev-1894s-projects";
  // Seen on GitHub for the first real task.
  assert.equal(previewAddress("hub-spacematch-frontend", "desk/3", team), "https://hub-spacematch-fron-git-cbaf05-linchpinglobaldev-1894s-projects.vercel.app");
  assert.equal(previewAddress("hub-spacematch-backend", "desk/12", "team"), "https://hub-spacematch-backend-git-desk-12-team.vercel.app");
});

test("progress lines are short and readable", () => {
  assert.equal(eventLine({ id: "1", type: "agent.tool_use", name: "bash", input: { command: "cd /workspace/frontend && npm run build 2>&1 | tail" } }), "Checking the work (npm run build)");
  assert.equal(eventLine({ id: "1", type: "agent.tool_use", name: "edit", input: { file_path: "/workspace/frontend/src/a.tsx" } }), "Changed frontend/src/a.tsx");
  assert.equal(eventLine({ id: "1", type: "agent.tool_use", name: "read", input: { file_path: "/workspace/frontend/src/a.tsx" } }), null);
  assert.equal(eventLine({ id: "1", type: "agent.message", content: [{ type: "text", text: "Adding\n the  button" }] }), "Adding the button");
});

test("plan first: progress lines, the planning request and the approved plan in the build", () => {
  const use = (name: string, input: Record<string, unknown>) => planLine({ id: "e", type: "agent.tool_use", name, input });
  assert.equal(use("read", { file_path: "/workspace/frontend/src/pages/InboxPage.tsx" }), "Reading frontend/src/pages/InboxPage.tsx");
  assert.equal(use("read", { file_path: "/mnt/session/uploads/screenshot-1.png" }), "Looking at your screenshots");
  assert.equal(use("grep", { pattern: "x" }), "Searching the code");
  assert.equal(use("write", { file_path: "/mnt/session/outputs/plan-1765700000.md" }), "Writing up the plan");
  assert.equal(use("bash", { command: "cd /workspace/backend && npm ci" }), "Getting the project ready");
  assert.equal(use("bash", { command: "python3 x.py" }), null);
  assert.equal(planLine({ id: "m", type: "agent.message", content: [{ type: "text", text: "Plan ready." }] }), null);

  const file = planFileName(1_765_700_000_123);
  assert.equal(file, "plan-1765700000.md");
  const ask = planRequest("# Add a filter", file, false);
  assert.match(ask, /PLANNING ONLY/);
  assert.match(ask, /\/mnt\/session\/outputs\/plan-1765700000\.md/);
  assert.match(ask, /don't run submit\.py/);
  assert.match(planRequest("# x", file, true), /changed the request/);

  const build = taskText({ title: "Add a filter", details: "On the Inbox page.", doneWhen: null, plan: "What you'll get:\n- A filter" }, []);
  assert.match(build, /## The plan the admin approved\nWhat you'll get:/);
  assert.doesNotMatch(taskText({ title: "t", details: "d", doneWhen: null }, []), /approved/);
});

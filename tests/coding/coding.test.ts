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
import { readDrawn } from "../../src/modules/coding/coding.drawn.js";
import { PREVIEW_SCRIPT } from "../../src/modules/coding/coding.preview-script.js";
import { previewAddress } from "../../src/modules/coding/coding.github.js";
import { config } from "../../src/config/index.js";
import { deployKohda, kohdaLive } from "../../src/modules/coding/coding.kohda.js";
import { isForbidden } from "../../src/modules/coding/coding.service.js";

/** The AI's machine: the repos cloned under workspace/ (all three by default; fewer = a session from before Kohda). */
function machine(repos = ["frontend", "backend", "kohda"]) {
  const root = mkdtempSync(join(tmpdir(), "desk-"));
  const git = (dir: string, ...args: string[]) => execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@t", ...args]).toString().trim();
  for (const repo of repos) {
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
  writeFileSync(script, SUBMIT_SCRIPT.replaceAll("/workspace/", `${root}/workspace/`).replace("/mnt/session/outputs", `${root}/outputs`).replace("/tmp/hub-preview.json", `${root}/hub-preview.json`));
  writeFileSync(join(root, "summary.md"), "Done.");
  return {
    root, git,
    work: (repo: string) => join(root, "workspace", repo),
    submit: (...how: string[]) => spawnSync("python3", [script, join(root, "summary.md"), ...(how.length ? how : ["--no-preview", "Nothing to see."])], { encoding: "utf8" }),
    preview: join(root, "hub-preview.json"),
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
    assert.deepEqual(out.repos.kohda.files, []);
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

test("submit.py hands over Kohda's changes, and refuses how Kohda is built and deployed", () => {
  const m = machine();
  try {
    mkdirSync(join(m.work("kohda"), "agents", "spacematch", "skills"), { recursive: true });
    writeFileSync(join(m.work("kohda"), "agents", "spacematch", "skills", "open-houses.md"), "# Open houses\n");
    assert.equal(m.submit().status, 0, m.submit().stderr);
    assert.deepEqual(m.result().repos.kohda.files.map((f: { path: string }) => f.path), ["agents/spacematch/skills/open-houses.md"]);
    for (const file of ["Dockerfile", "render.yaml"]) {
      writeFileSync(join(m.work("kohda"), file), "x\n");
      assert.match(m.submit().stderr, new RegExp(`kohda/${file} must not be changed`));
      rmSync(join(m.work("kohda"), file));
    }
    writeFileSync(join(m.work("backend"), "Dockerfile"), "FROM node\n"); // only Kohda's Dockerfile is off limits
    assert.equal(m.submit().status, 0);
  } finally { m.clean(); }
});

test("submit.py in a session from before Kohda was added leaves Kohda out", () => {
  const m = machine(["frontend", "backend"]);
  try {
    writeFileSync(join(m.work("backend"), "a.txt"), "two\n");
    const r = m.submit();
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(Object.keys(m.result().repos).sort(), ["backend", "frontend"]);
  } finally { m.clean(); }
});

test("submit.py hands over the preview, and never one from before the last change", () => {
  const m = machine();
  try {
    const web = m.work("frontend");
    writeFileSync(join(web, "a.txt"), "two\n");
    assert.match(m.submit("").stderr, /No preview yet/);
    assert.match(m.submit("--no-preview", " ").stderr, /Hands the finished work/); // a reason is needed
    m.git(web, "add", "-A");
    const pages = [{ path: "/listings", title: "Listings", html: "<p>hi</p>" }];
    writeFileSync(m.preview, JSON.stringify({ trees: { [web]: m.git(web, "write-tree") }, pages, files: {} }));
    assert.equal(m.submit("").status, 0);
    assert.deepEqual(m.result().preview, { pages, files: {} });
    writeFileSync(join(web, "a.txt"), "three\n");
    assert.match(m.submit("").stderr, /changed after the preview/);
    assert.equal(m.submit("--same-preview").status, 0);
  } finally { m.clean(); }
});

test("a preview keeps only still pages, styles, pictures and fonts", () => {
  const data = Buffer.from("x").toString("base64");
  const got = readDrawn({
    pages: [{ path: "/listings", title: null, html: "<p>hi</p>" }],
    files: {
      "0123456789abcdef.png": { type: "image/png", data }, "0123456789abcdef.js": { type: "text/javascript", data },
      "../../etc/passwd": { type: "image/png", data }, "page-0.html": { type: "text/css", data },
    },
  });
  assert.deepEqual(got?.pages, [{ path: "/listings", title: "" }]);
  assert.deepEqual(got?.files.map(f => f.name), ["page-0.html", "0123456789abcdef.png"]);
  for (const bad of [null, {}, { pages: [] }, { pages: "x" }, { note: "why" }]) assert.equal(readDrawn(bad), null);
});

test("the preview script is valid Python and explains itself", () => {
  const root = mkdtempSync(join(tmpdir(), "desk-"));
  try {
    writeFileSync(join(root, "preview.py"), PREVIEW_SCRIPT);
    assert.match(spawnSync("python3", [join(root, "preview.py")], { encoding: "utf8" }).stderr, /--data/);
  } finally { rmSync(root, { recursive: true }); }
});

test("the Hub refuses the same files by itself", () => {
  for (const p of [".github/workflows/ci.yml", "vercel.json", "vercel.ts", ".env", ".env.local", "../x", "/etc/passwd", "a/../../b", ".git/config", "a//b", ".GitHub/x", "render.yaml"]) assert.equal(isForbidden(p), true, p);
  for (const p of ["src/app.ts", ".env.example", "src/vercel.json.ts", ".gitignore", "docs/a b.md", "Dockerfile"]) assert.equal(isForbidden(p), false, p);
  assert.equal(isForbidden("Dockerfile", "kohda"), true);
  assert.equal(isForbidden("agents/spacematch/skills/listings.md", "kohda"), false);
});

test("Kohda counts as live once the commit it runs includes the merge", async () => {
  const kohda = config.kohda as { url?: string };
  const saved = { url: kohda.url, fetch: globalThis.fetch };
  let health: unknown = {};
  kohda.url = "https://kohda.test";
  globalThis.fetch = (async (url: string) => {
    if (String(url) === "https://kohda.test/health") return new Response(JSON.stringify(health));
    throw new Error(`unexpected ${url}`);
  }) as typeof fetch;
  try {
    health = { ok: true, commit: null };
    assert.deepEqual(await kohdaLive("abc"), { state: "waiting", note: "Kohda doesn't report its version (it isn't running on Render)." });
    health = { ok: true, commit: "abc" };
    assert.deepEqual(await kohdaLive("abc"), { state: "passed" });
    kohda.url = undefined;
    assert.equal((await kohdaLive("abc")).state, "waiting");
    assert.equal(await deployKohda(), false); // no hook set, or (fetch is stubbed) Render is never reached from a test
  } finally {
    kohda.url = saved.url;
    globalThis.fetch = saved.fetch;
  }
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

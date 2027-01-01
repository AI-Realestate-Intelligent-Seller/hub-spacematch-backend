// npm run test:coding — Coding desk tasks in an admin's own GitHub repo: working out the repo from what was said,
// GitHub calls with the admin's token and default branch, the hand-over script, what may be touched, and checks.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ownSubmitScript } from "../../src/modules/coding/coding.agent.js";
import { branchHead, type Gh, mainHead, openPull } from "../../src/modules/coding/coding.github.js";
import { pickRepo } from "../../src/modules/coding/coding.repos.js";
import { isForbidden, NO_CHECKS_AFTER_MS, ownChecks } from "../../src/modules/coding/coding.service.js";
import { pickedRepo } from "../../src/modules/coding/coding.voice.js";

const NAMES = ["sajeel/portfolio-site", "sajeel/shop-api", "acme/site", "other/site"];

test("the repo a request names is picked; anything unsure is left to ask", () => {
  assert.equal(pickRepo("in portfolio-site: add dark mode", NAMES), "sajeel/portfolio-site");
  assert.equal(pickRepo("In sajeel/shop-api: fix the login", NAMES), "sajeel/shop-api");
  assert.equal(pickRepo("fix sajeel/shop-api login", NAMES), "sajeel/shop-api");
  assert.equal(pickRepo("the shop api login is broken in shop-api", NAMES), "sajeel/shop-api");
  assert.equal(pickRepo("add a phone filter to New Leads", NAMES), null);
  assert.equal(pickRepo("in site: new footer", NAMES), null); // two repos are called "site"
  assert.equal(pickRepo("change the site footer", NAMES), null);
  assert.equal(pickRepo("in nowhere: x", NAMES), null);
});

test("voice only ever returns hub, unclear or a listed repo", () => {
  assert.equal(pickedRepo("sajeel/Shop-API", NAMES), "sajeel/shop-api");
  assert.equal(pickedRepo("hub", NAMES), "hub");
  assert.equal(pickedRepo("someone/else", NAMES), "unclear");
  assert.equal(pickedRepo(undefined, NAMES), "unclear");
  assert.equal(pickedRepo("sajeel/shop-api", []), "hub");
});

test("an own repo is reached with the admin's token and its own default branch", async () => {
  const saved = globalThis.fetch;
  const calls: { url: string; auth: string | null; body?: string }[] = [];
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    calls.push({ url: String(url), auth: new Headers(init.headers).get("authorization"), body: init.body as string | undefined });
    if (String(url).includes("/pulls?state=open")) return new Response("[]");
    if (String(url).endsWith("/pulls")) return new Response(JSON.stringify({ number: 4, html_url: "https://github.com/sajeel/site/pull/4" }));
    return new Response(JSON.stringify({ object: { sha: "abc" } }));
  }) as typeof fetch;
  const own: Gh = { name: "sajeel/site", token: "user-token", main: "master" };
  try {
    assert.equal(await branchHead(own, "desk/3"), "abc");
    assert.match(calls[0]!.url, /\/repos\/sajeel\/site\/git\/ref\/heads\/desk\/3$/);
    assert.equal(calls[0]!.auth, "Bearer user-token");
    await mainHead(own);
    assert.match(calls[1]!.url, /\/git\/ref\/heads\/master$/);
    assert.deepEqual(await openPull(own, "desk/3", "T", "B"), { number: 4, url: "https://github.com/sajeel/site/pull/4" });
    assert.equal(JSON.parse(calls.at(-1)!.body!).base, "master");
    assert.match(calls.at(-2)!.url, /head=sajeel:desk\/3/);
  } finally {
    globalThis.fetch = saved;
  }
});

test("an own repo may change its deployment files, never its workflows or secrets", () => {
  for (const p of [".github/workflows/ci.yml", ".env", ".env.production", "../x", ".git/config"]) assert.equal(isForbidden(p, "own"), true, p);
  for (const p of ["vercel.json", "render.yaml", "Dockerfile", ".env.example", "src/app.ts"]) assert.equal(isForbidden(p, "own"), false, p);
  assert.equal(isForbidden("vercel.json"), true); // the Hub's are still off limits
});

test("an own repo with no checks counts as checked after a few minutes", () => {
  assert.deepEqual(ownChecks({ state: "waiting" }, 60_000), { state: "waiting" });
  assert.deepEqual(ownChecks({ state: "waiting" }, NO_CHECKS_AFTER_MS + 1), { state: "passed", note: "No automatic checks in this repo" });
  const running = { state: "waiting" as const, url: "https://github.com/x/y/actions/runs/1" };
  assert.deepEqual(ownChecks(running, NO_CHECKS_AFTER_MS + 1), running); // running checks are waited for
  assert.deepEqual(ownChecks({ state: "failed", note: "x" }, NO_CHECKS_AFTER_MS + 1), { state: "failed", note: "x" });
});

test("submit.py in an own repo uses its default branch and hands it over as `own`", () => {
  const root = mkdtempSync(join(tmpdir(), "desk-own-"));
  const git = (dir: string, ...args: string[]) => execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@t", ...args]).toString().trim();
  try {
    const origin = join(root, "origin");
    mkdirSync(origin);
    git(origin, "init", "-q", "-b", "master");
    writeFileSync(join(origin, "a.txt"), "one\n");
    git(origin, "add", "-A");
    git(origin, "commit", "-qm", "start");
    const work = join(root, "workspace", "repo");
    execFileSync("git", ["clone", "-q", origin, work]);
    const script = join(root, "submit.py");
    writeFileSync(script, ownSubmitScript("master").replaceAll("/workspace/", `${root}/workspace/`).replace("/mnt/session/outputs", `${root}/outputs`));
    writeFileSync(join(root, "summary.md"), "Done.");
    const submit = () => spawnSync("python3", [script, join(root, "summary.md"), "--no-preview", "Nothing to see."], { encoding: "utf8" });

    writeFileSync(join(work, "a.txt"), "two\n");
    writeFileSync(join(work, "vercel.json"), "{}");
    const r = submit();
    assert.equal(r.status, 0, r.stderr);
    const out = JSON.parse(readFileSync(join(root, "outputs", readdirSync(join(root, "outputs")).sort().at(-1)!), "utf8"));
    assert.deepEqual(Object.keys(out.repos), ["own"]);
    assert.equal(out.repos.own.base, git(origin, "rev-parse", "master"));
    assert.deepEqual(out.repos.own.files.map((f: { path: string }) => f.path).sort(), ["a.txt", "vercel.json"]);

    mkdirSync(join(work, ".github"));
    writeFileSync(join(work, ".github", "x.yml"), "x");
    assert.match(submit().stderr, /own\/\.github\/x\.yml must not be changed/);
  } finally {
    rmSync(root, { recursive: true });
  }
});

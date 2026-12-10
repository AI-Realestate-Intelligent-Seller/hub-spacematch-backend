// npm run coding:check — can the Coding desk's two GitHub tokens do what they're for? Changes nothing on GitHub: each
// write is tried with a commit or branch that doesn't exist, so GitHub answers "allowed, but invalid" (422) when the
// token may write, and 403 when it may not. (Reading proves nothing: anyone can read a public repository.)
import { pathToFileURL } from "node:url";
import { config } from "../config/index.js";
import { REPOS } from "../modules/coding/coding.model.js";

async function status(repo: string, token: string, method: string, path: string, body?: unknown) {
  const res = await fetch(`${config.coding.githubApi}/repos/${repo}${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "hub-coding-desk", ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(30_000),
  });
  return res.status;
}
const NOWHERE = "desk/permission-check";
const writeContents = (repo: string, token: string) => status(repo, token, "POST", "/git/refs", { ref: `refs/heads/${NOWHERE}`, sha: "0".repeat(40) });
const writePulls = (repo: string, token: string) => status(repo, token, "POST", "/pulls", { title: "Permission check", head: NOWHERE, base: "main" });

const line = (ok: boolean, text: string) => {
  console.log(`  ${ok ? "ok     " : "PROBLEM"} ${text}`);
  return ok;
};
const explain = (code: number) =>
  code === 401 ? "GitHub doesn't know this token (copied wrong, replaced or expired)"
  : code === 403 || code === 404 ? "not allowed: still waiting for the owner's approval, or this permission or repository is missing"
  : `GitHub answered ${code}`;

/** Prints one line per permission; true when everything is as it should be. */
export async function checkGithub(): Promise<boolean> {
  const { githubToken, githubReadToken, repos } = config.coding;
  if (!githubToken || !githubReadToken) {
    console.log(`Not set in backend/.env: ${[!githubToken && "CODING_GITHUB_TOKEN", !githubReadToken && "CODING_GITHUB_READ_TOKEN"].filter(Boolean).join(", ")}`);
    return false;
  }
  let good = true;
  for (const repo of REPOS) {
    const name = repos[repo];
    console.log(name);
    for (const [what, test] of [["Contents: read and write", writeContents], ["Pull requests: read and write", writePulls]] as const) {
      const code = await test(name, githubToken);
      good = line(code === 422, `CODING_GITHUB_TOKEN       ${what}${code === 422 ? "" : ` - ${explain(code)}`}`) && good;
    }
    for (const [what, path] of [["Actions: read", "/actions/runs?per_page=1"], ["Commit statuses: read", "/commits/main/status"]] as const) {
      const code = await status(name, githubToken, "GET", path);
      good = line(code === 200, `CODING_GITHUB_TOKEN       ${what}${code === 200 ? "" : ` - ${explain(code)}`}`) && good;
    }
    const read = await status(name, githubReadToken, "GET", "/git/ref/heads/main");
    const write = read === 200 ? await writeContents(name, githubReadToken) : 0;
    good = line(read === 200 && write !== 422, `CODING_GITHUB_READ_TOKEN  ${read !== 200 ? explain(read) : write === 422 ? "can WRITE, but must be read-only. Are the two tokens swapped?" : "Contents: read only"}`) && good;
  }
  console.log(good ? "\nBoth GitHub tokens are ready." : "\nFix the PROBLEM lines, then run this again: npm run coding:check");
  return good;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  checkGithub().then(good => { process.exitCode = good ? 0 : 1; }, e => {
    console.error("Failed:", e instanceof Error ? e.message : String(e));
    process.exitCode = 1;
  });
}

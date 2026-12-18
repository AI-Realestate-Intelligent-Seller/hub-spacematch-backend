// The GitHub calls the Coding desk makes (REST, with CODING_GITHUB_TOKEN). The AI itself never writes to GitHub.
import { createHash } from "node:crypto";
import { config } from "../../config/index.js";
import { HttpError } from "../../utils/http-error.js";
import { logger } from "../../utils/logger.js";
import type { ChangedFile, Check, Repo } from "./coding.model.js";

const MAIN = "main";
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- GitHub's replies, read field by field

async function call<T = Json>(method: string, repo: Repo, path: string, body?: unknown): Promise<T> {
  const name = config.coding.repos[repo];
  let res: Response;
  try {
    res = await fetch(`${config.coding.githubApi}/repos/${name}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${config.coding.githubToken}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "hub-coding-desk",
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(30_000),
    });
  } catch {
    throw new HttpError(502, "github_error", "GitHub didn't answer. Try again in a minute.");
  }
  if (res.status === 204) return undefined as T;
  const data = (await res.json().catch(() => ({}))) as Json;
  if (!res.ok) {
    // GitHub names the permission a refused call needs, e.g. "contents=write".
    const needs = res.headers.get("x-accepted-github-permissions")?.slice(0, 100);
    if (res.status === 403) logger.warn("coding desk: GitHub refused", { method, repo: name, path, needs, message: String(data.message ?? "").slice(0, 200) });
    const message =
      res.status === 401 ? "GitHub didn't accept the token (CODING_GITHUB_TOKEN). It may have expired."
      : res.status === 403 ? `CODING_GITHUB_TOKEN may not do this on ${name}${needs ? ` (it needs ${needs})` : ""}. The token may still be waiting for the organization owner's approval, or miss that permission. Run "npm run coding:check" in the backend.`
      : res.status === 404 ? `GitHub couldn't find this on ${name}, or the token can't see that repository.`
      : `GitHub refused: ${String(data.message ?? res.status).slice(0, 200)}`;
    throw new HttpError(502, "github_error", message, { status: res.status });
  }
  return data as T;
}
export const githubStatus = (e: unknown) => (e instanceof HttpError ? (e.details as { status?: number } | undefined)?.status : undefined);
const missing = (e: unknown) => {
  if (githubStatus(e) === 404 || githubStatus(e) === 422) return null;
  throw e;
};

export const branchHead = (repo: Repo, branch: string) =>
  call(`GET`, repo, `/git/ref/heads/${branch}`).then(r => r.object.sha as string, missing);
export const mainHead = async (repo: Repo) => {
  const sha = await branchHead(repo, MAIN);
  if (!sha) throw new HttpError(502, "github_error", `${config.coding.repos[repo]} has no "${MAIN}" branch.`);
  return sha;
};
/** True when `sha` is a commit of main (so the changes really are based on our code). */
export const isOnMain = (repo: Repo, sha: string) =>
  call("GET", repo, `/compare/${sha}...${MAIN}?per_page=1`).then(r => r.status === "ahead" || r.status === "identical", e => missing(e) ?? false);

/** True when commit `sha` is part of `ref`'s history (`ref` is it, or came after it). */
export const contains = (repo: Repo, sha: string, ref: string) =>
  call("GET", repo, `/compare/${sha}...${ref}?per_page=1`).then(r => r.status === "ahead" || r.status === "identical", e => missing(e) ?? false);

export type NewFile = ChangedFile & { mode?: "100644" | "100755" | "120000"; content?: string };
const utf8 = new TextDecoder("utf-8", { fatal: true });

/** One commit on top of `parents`, holding `base`'s files with these changes. Returns its sha. */
export async function commit(repo: Repo, base: string, parents: string[], message: string, files: NewFile[]) {
  const baseTree = (await call("GET", repo, `/git/commits/${base}`)).tree.sha as string;
  let tree = baseTree;
  if (files.length) {
    const entries: Json[] = [];
    for (const f of files) {
      if (f.status === "deleted") {
        entries.push({ path: f.path, mode: "100644", type: "blob", sha: null });
        continue;
      }
      const bytes = Buffer.from(f.content ?? "", "base64");
      const entry = { path: f.path, mode: f.mode ?? "100644", type: "blob" };
      let text: string | undefined;
      try {
        text = utf8.decode(bytes);
        if (Buffer.byteLength(text) !== bytes.length) text = undefined; // a BOM would be dropped
      } catch { /* a binary file: uploaded on its own */ }
      entries.push(text === undefined ? { ...entry, sha: (await call("POST", repo, "/git/blobs", { content: f.content, encoding: "base64" })).sha } : { ...entry, content: text });
    }
    tree = (await call("POST", repo, "/git/trees", { base_tree: baseTree, tree: entries })).sha;
  }
  return (await call("POST", repo, "/git/commits", { message, tree, parents })).sha as string;
}

export async function pointBranch(repo: Repo, branch: string, sha: string, exists: boolean) {
  if (exists) await call("PATCH", repo, `/git/refs/heads/${branch}`, { sha, force: false });
  else await call("POST", repo, "/git/refs", { ref: `refs/heads/${branch}`, sha });
}
/** A text file at a commit (null when it isn't there). Files over 1 MB come back empty from this API: not used for those. */
export async function readFile(repo: Repo, path: string, ref: string): Promise<string | null> {
  const got = await call("GET", repo, `/contents/${path.split("/").map(encodeURIComponent).join("/")}?ref=${encodeURIComponent(ref)}`).catch(missing);
  return got && typeof got.content === "string" ? Buffer.from(got.content, "base64").toString("utf8") : null;
}

export const deleteBranch = (repo: Repo, branch: string) => call("DELETE", repo, `/git/refs/heads/${branch}`).catch(missing);

export async function openPull(repo: Repo, branch: string, title: string, body: string) {
  const owner = config.coding.repos[repo].split("/")[0];
  const [open] = await call<Json[]>("GET", repo, `/pulls?state=open&head=${owner}:${branch}`);
  const pull: Json = open ?? (await call("POST", repo, "/pulls", { title, body, head: branch, base: MAIN }));
  return { number: pull.number as number, url: pull.html_url as string };
}
export const closePull = (repo: Repo, number: number) => call("PATCH", repo, `/pulls/${number}`, { state: "closed" }).catch(missing);

export async function readPull(repo: Repo, number: number) {
  const p = await call("GET", repo, `/pulls/${number}`);
  return {
    head: p.head.sha as string,
    open: p.state === "open",
    merged: p.merged ? (p.merge_commit_sha as string) : null,
    /** null while GitHub is still working it out. */
    mergeable: p.mergeable as boolean | null,
  };
}

/** Merges exactly the commit the admin looked at; GitHub refuses if the branch moved since. */
export async function merge(repo: Repo, number: number, sha: string, title: string) {
  return (await call("PUT", repo, `/pulls/${number}/merge`, { sha, merge_method: "squash", commit_title: title })).sha as string;
}

/** Our CI (.github/workflows/ci.yml) on this commit. */
export async function readChecks(repo: Repo, sha: string): Promise<Check> {
  const runs = (await call("GET", repo, `/actions/runs?head_sha=${sha}&per_page=20`)).workflow_runs as Json[];
  // The newest run of each workflow counts (a re-run replaces the old one).
  const latest = [...new Map(runs.slice().sort((a, b) => a.run_number - b.run_number).map(r => [r.workflow_id, r])).values()];
  if (!latest.length) return { state: "waiting" };
  const failed = latest.find(r => r.status === "completed" && !["success", "skipped", "neutral"].includes(r.conclusion));
  if (failed) {
    const jobs = (await call("GET", repo, `/actions/runs/${failed.id}/jobs?per_page=20`).catch(() => ({ jobs: [] }))).jobs as Json[];
    const step = jobs.flatMap(j => (j.steps ?? []) as Json[]).find(s => s.conclusion === "failure")?.name;
    return { state: "failed", note: step ? `"${step}" failed` : `The checks ended as "${failed.conclusion}"`, url: failed.html_url };
  }
  return { state: latest.every(r => r.status === "completed") ? "passed" : "waiting", url: latest[0]!.html_url };
}

/** Vercel reports each build of a commit to GitHub as a commit status named "Vercel". */
export async function readDeployment(repo: Repo, sha: string): Promise<Check> {
  const all = (await call("GET", repo, `/commits/${sha}/status?per_page=100`)).statuses as Json[];
  const vercel = all.filter(s => /^vercel\b/i.test(s.context));
  const failed = vercel.find(s => s.state === "failure" || s.state === "error");
  if (failed) return { state: "failed", note: String(failed.description || "Vercel couldn't build it").slice(0, 200), url: failed.target_url ?? undefined };
  return { state: vercel.length && vercel.every(s => s.state === "success") ? "passed" : "waiting", url: vercel[0]?.target_url ?? undefined };
}

/**
 * The address Vercel gives a branch's preview: <project>-git-<branch>-<team>.vercel.app. Too long for a web address (63
 * characters)? Then the project is cut short and the branch becomes a code. frontend/vercel.ts has the same rule.
 */
export function previewAddress(project: string, branch: string, team: string) {
  const full = `${project}-git-${branch.replace(/[^a-zA-Z0-9]+/g, "-").toLowerCase()}-${team}`;
  if (full.length <= 63) return `https://${full}.vercel.app`;
  const end = `-git-${createHash("sha256").update(`git-${branch}${project}`).digest("hex").slice(0, 6)}-${team}`;
  return `https://${project.slice(0, 63 - end.length)}${end}.vercel.app`;
}
export const previewUrl = (repo: Repo, branch: string) => previewAddress(config.coding.repos[repo].split("/")[1]!, branch, config.coding.vercelTeam);

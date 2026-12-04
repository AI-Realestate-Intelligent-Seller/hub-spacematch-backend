// Copy the Academy's private training PDFs into storage (training/<file>.pdf). Dry run by default; add --apply.
//
//   CONVEX_AUTH_TOKEN=<jwt> npx tsx src/cli/import-training-files.ts --convex [--apply]
//       From the old Hub's Convex storage (trainingFiles:urls, the call the live /training page makes). The token is a
//       signed-in Hub user's Convex JWT (live Hub → DevTools → Local Storage → __convexAuthJWT_…), valid about an hour.
//   npx tsx src/cli/import-training-files.ts <directory> [--apply]
//       From a folder of PDFs named <file>.pdf (the ids in training.defs.ts).
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { putObject } from "../integrations/storage/storage.client.js";
import { TRAINING_FILES, trainingFileKey } from "../modules/learning/learning.service.js";

const args = process.argv.slice(2);
const apply = args.includes("--apply");
const source = args.find(a => a !== "--apply");
if (!source) throw new Error("Usage: npx tsx src/cli/import-training-files.ts (--convex | <directory>) [--apply]");

async function fromConvex(): Promise<Record<string, () => Promise<Buffer>>> {
  const url = (process.env.CONVEX_URL || "https://astute-greyhound-719.convex.cloud").replace(/\/$/, "");
  const token = process.env.CONVEX_AUTH_TOKEN?.trim();
  if (!token) throw new Error("Set CONVEX_AUTH_TOKEN (see the top of this file).");
  const r = await fetch(`${url}/api/query`, {
    method: "POST", headers: { "content-type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify({ path: "trainingFiles:urls", args: {}, format: "json" }), signal: AbortSignal.timeout(30_000),
  });
  const body = z.object({ status: z.string(), value: z.record(z.string(), z.string().nullable()).optional(), errorMessage: z.string().optional() }).parse(await r.json());
  if (body.status !== "success" || !body.value) throw new Error(`Convex trainingFiles:urls failed: ${body.errorMessage ?? r.status} (is the token fresh?)`);
  const out: Record<string, () => Promise<Buffer>> = {};
  for (const [file, link] of Object.entries(body.value)) {
    if (!link) continue;
    out[file] = async () => {
      const res = await fetch(link, { signal: AbortSignal.timeout(120_000) });
      if (!res.ok) throw new Error(`Download ${file} failed: ${res.status}`);
      return Buffer.from(await res.arrayBuffer());
    };
  }
  return out;
}

const found = source === "--convex"
  ? await fromConvex()
  : Object.fromEntries(TRAINING_FILES.map(f => [f, () => readFile(join(source, `${f}.pdf`))]));
let n = 0;
for (const file of TRAINING_FILES) {
  const read = found[file];
  if (!read) { console.log(`Missing: ${file}`); continue; }
  if (!apply) { console.log(`Found: ${file}`); n++; continue; }
  const data = await read().catch(e => { console.log(`Missing: ${file} (${(e as Error).message})`); return null; });
  if (!data) continue;
  if (data.subarray(0, 4).toString("ascii") !== "%PDF") { console.log(`Not a PDF, skipped: ${file}`); continue; }
  await putObject(trainingFileKey(file), data, "application/pdf");
  console.log(`Uploaded ${file} (${(data.length / 1e6).toFixed(1)} MB)`);
  n++;
}
console.log(apply ? `Uploaded ${n} of ${TRAINING_FILES.length} training files.` : `Found ${n} of ${TRAINING_FILES.length}. Add --apply to upload.`);
process.exit(n ? 0 : 1);

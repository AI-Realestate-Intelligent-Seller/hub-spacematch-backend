// Read an extracted legacy snapshot. Dry run by default. Existing backend records win on rerun.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { getDb, getOrm } from "../db/client.js";
import { deskAgents, deskLeads } from "../modules/desk/desk.model.js";

const [directory, option, ...extra] = process.argv.slice(2);
if (!directory || (option && option !== "--apply") || extra.length) {
  throw new Error("Usage: node --import tsx src/cli/import-desk.ts <extracted-snapshot> [--apply]");
}

const time = z.number().int().min(0).max(8640000000000000);
const shortId = z.string().regex(/^[\w-]{1,120}$/);
const history = z.array(z.object({ at: time, by: z.string(), text: z.string() }));
const legacyLead = z.object({
  _id: shortId, _creationTime: z.number(), createdAt: time, createdBy: z.string(),
  agentEmail: z.email().optional(), token: z.string().regex(/^[a-z0-9]{24}$/).optional(),
  stage: z.enum(["to_vet", "booked", "accepted", "needs_agent", "done", "closed"]),
  source: z.string(), leadType: z.string(), name: z.string(), details: z.record(z.string(), z.string()), history,
  bookedAt: time.optional(), apptStart: time.optional(), apptMinutes: z.number().int().positive().optional(),
}).passthrough();
const legacyProfile = z.object({
  email: z.email(), areas: z.string(), specialties: z.array(z.string()), languages: z.array(z.string()), active: z.boolean(),
  hours: z.record(z.string(), z.tuple([z.number(), z.number()]).nullable()).optional(),
});

async function rows<T>(table: string, schema: z.ZodType<T>) {
  const input = await readFile(join(directory!, table, "documents.jsonl"), "utf8");
  return input.split(/\r?\n/).filter(line => line.trim()).map((line, index) => {
    try { return schema.parse(JSON.parse(line)); }
    catch { throw new Error(`Invalid row ${index + 1} in ${table}/documents.jsonl`); }
  });
}

const [leads, agents] = await Promise.all([rows("deskLeads", legacyLead), rows("deskAgents", legacyProfile)]);
console.log(`Validated ${leads.length} Desk leads and ${agents.length} booking profiles.`);
if (option === "--apply") {
  const counts = await getOrm().transaction(async tx => {
    let importedLeads = 0;
    let importedProfiles = 0;
    for (const { _id, _creationTime, createdAt, createdBy, agentEmail, stage, token, ...data } of leads) {
      const added = await tx.insert(deskLeads).values({
        id: _id, createdAt: new Date(createdAt), createdBy, agentEmail: agentEmail?.toLowerCase(), stage, token, data,
      }).onConflictDoNothing({ target: deskLeads.id }).returning({ id: deskLeads.id });
      importedLeads += added.length;
    }
    for (const { email, ...profile } of agents) {
      const added = await tx.insert(deskAgents).values({ email: email.toLowerCase(), profile })
        .onConflictDoNothing().returning({ email: deskAgents.email });
      importedProfiles += added.length;
    }
    return { importedLeads, importedProfiles };
  });
  console.log(`Imported ${counts.importedLeads} Desk leads and ${counts.importedProfiles} booking profiles.`);
  await getDb().end();
}

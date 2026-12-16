// Website "Trusted Local Pros" unlock (POST /public/pro-contact) against a real, throwaway Postgres.
// Runs only with PRO_TEST_DATABASE_URL pointing at a LOCAL database with the migrations applied:
//   PRO_TEST_DATABASE_URL=postgres://user:pass@127.0.0.1:5434/hub_pro_test npx tsx --test tests/vendors/*.test.ts
// (the app's client connects with ssl "require", so the local server needs SSL on, any self-signed cert).
import assert from "node:assert/strict";
import { after, before, test } from "node:test";

const url = process.env.PRO_TEST_DATABASE_URL ?? "";
const local = /@(127\.0\.0\.1|localhost|\[::1\])[:/]/.test(url);
if (url && !local) throw new Error("PRO_TEST_DATABASE_URL must be a local database.");
if (local) process.env.DATABASE_URL = url; // before the app's config loads

type Svc = typeof import("../../src/modules/vendors/pro-contact.service.js");
let svc: Svc;
let db: typeof import("../../src/db/client.js");
let sql: import("postgres").Sql;
let pro = "", hidden = "";

before(async () => {
  if (!local) return;
  svc = await import("../../src/modules/vendors/pro-contact.service.js");
  db = await import("../../src/db/client.js");
  sql = db.getDb();
  await sql`delete from jobs`;
  await sql`delete from form_submissions where form_id = 'pro-intro'`;
  await sql`delete from vendors where name like 'zz-pro-%'`;
  const add = async (name: string, extra: Record<string, unknown> = {}) => {
    const [r] = await sql`insert into vendors ${sql({ id: `v-${name}`, name, company: "Acme Mortgage", category: "Lenders", subcategory: "Jumbo",
      phone: "(312) 555-0100", email: "pat@acme.test", website: "acme.test", added_by_email: "a@x.test", added_by_name: "A", ...extra } as never)} returning id`;
    return r!.id as string;
  };
  pro = await add("zz-pro-pat");
  hidden = await add("zz-pro-off", { on_website: false });
});
after(async () => { if (local) await sql.end(); });

const leads = () => sql`select * from form_submissions where form_id = 'pro-intro' order by created_at`;
const jobs = () => sql`select kind from jobs order by kind`;

test("pro contact: refuses bad input with plain messages", { skip: !local }, async () => {
  await assert.rejects(svc.proContact({ id: pro, fullName: "P" , email: "p@x.test" }), /add your name/);
  await assert.rejects(svc.proContact({ id: pro, fullName: "Pat Visitor" }), /email or a phone/);
  await assert.rejects(svc.proContact({ id: pro, fullName: "Pat Visitor", email: "nope" }), /email doesn't look right/);
  await assert.rejects(svc.proContact({ id: pro, fullName: "Pat Visitor", phone: "555-01" }), /phone number doesn't look right/);
  await assert.rejects(svc.proContact({ id: hidden, fullName: "Pat Visitor", email: "p@x.test" }), /no longer listed/);
  await assert.rejects(svc.proContact({ id: "nope", fullName: "Pat Visitor", email: "p@x.test" }), /no longer listed/);
  assert.equal((await leads()).length, 0);
});

test("pro contact: the honeypot gets no contact and no lead", { skip: !local }, async () => {
  const r = await svc.proContact({ id: pro, fullName: "Bot", email: "b@x.test", website: "spam.test" });
  assert.deepEqual(r, { ok: true, contact: {} });
  assert.equal((await leads()).length, 0);
});

test("pro contact: first unlock returns the contact and makes one team lead + its emails", { skip: !local }, async () => {
  const r = await svc.proContact({ id: pro, fullName: "Visitor One", email: "One@Visitor.test", need: "Pre-approval", page: "https://spacematchinc.com/trusted-local-pros" });
  assert.deepEqual(r.contact, { name: "zz-pro-pat", company: "Acme Mortgage", phone: "(312) 555-0100", email: "pat@acme.test", website: "acme.test" });
  const [lead, ...rest] = await leads();
  assert.equal(rest.length, 0);
  assert.equal(lead!.is_lead, true);
  assert.equal(lead!.agent_email, null); // team inbox
  assert.equal(lead!.contact_email, "one@visitor.test");
  assert.equal(lead!.answers["Pros requested"], "zz-pro-pat · Acme Mortgage · Lenders / Jumbo");
  assert.equal(lead!.answers["Looking for help with"], "Pre-approval");
  assert.deepEqual((await jobs()).map(j => j.kind), ["forms.escalate", "forms.received"]);
});

test("pro contact: the same visitor within 24h adds to the open request, no new lead or email", { skip: !local }, async () => {
  const other = (await sql`insert into vendors ${sql({ id: "v-zz-pro-ink", name: "zz-pro-ink", category: "Inspectors", phone: "312 555 0199",
    added_by_email: "a@x.test", added_by_name: "A" } as never)} returning id`)[0]!.id as string;
  await svc.proContact({ id: other, fullName: "Visitor One", email: "one@visitor.test", phone: "(773) 555-0123", need: "Inspection" });
  await svc.proContact({ id: other, fullName: "Visitor One", phone: "773.555.0123" }); // same person by phone, same pro: no change
  const all = await leads();
  assert.equal(all.length, 1);
  assert.equal(all[0]!.answers["Pros requested"], "zz-pro-pat · Acme Mortgage · Lenders / Jumbo\nzz-pro-ink · Inspectors");
  assert.equal(all[0]!.answers["Looking for help with"], "Pre-approval\nInspection");
  assert.equal(all[0]!.contact_phone, "(773) 555-0123");
  assert.equal((await jobs()).length, 2);
});

test("pro contact: a different visitor is a new lead", { skip: !local }, async () => {
  await svc.proContact({ id: pro, fullName: "Visitor Two", phone: "(312) 555-0142" });
  assert.equal((await leads()).length, 2);
  assert.equal((await jobs()).length, 4);
});

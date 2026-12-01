// Job "sellerLists.build" (worker): county records → filtered, ranked list → two CSVs in storage → delivered.
// Then the bill ($5 per ZIP unless it's the agent's first list) and the "your list is ready" email.
import { putObject } from "../../integrations/storage/storage.client.js";
import { logger } from "../../utils/logger.js";
import { listByStatus } from "../listings/listing.repository.js";
import { notify } from "./seller-list.mail.js";
import type { OrderFile } from "./seller-list.model.js";
import { detailsCsv, mailingCsv, marketKey, selectList } from "./seller-list.rank.js";
import * as repo from "./seller-list.repository.js";
import { priceFor } from "./seller-list.service.js";
import { fetchParcels } from "./sources/cook-county.js";
import { startFirstDrop } from "../mailers/mail-order.service.js";

const MAX_ATTEMPTS = 3;

export async function runBuild(orderId: string) {
  const start = await repo.findById(orderId);
  if (!start || (start.status !== "queued" && start.status !== "building")) return; // cancelled, or already done
  const attempt = start.attempts + 1;
  let o = await repo.transition(orderId, ["queued", "building"], { status: "building", statusNote: "Starting", attempts: attempt, pickedUpAt: new Date() });
  if (!o) return;
  const progress = async (note: string) => void (await repo.update(orderId, { statusNote: note }));
  const signal = AbortSignal.timeout(12 * 60_000); // under the job queue's 15-minute stale window
  try {
    const parcels = await fetchParcels(o.zips, progress, signal);
    await progress("Filtering and ranking the owners");
    // Homes on the market in the Hub stay off the list.
    const live = await listByStatus(["Coming soon", "Active", "Under contract"]);
    const onMarket = new Set(
      live
        .map(l => {
          const zip = l.address.match(/\b(\d{5})(?:-\d{4})?\s*$/)?.[1] ?? "";
          return zip ? marketKey(l.address.split(",")[0] ?? "", zip) : "";
        })
        .filter(Boolean),
    );
    const { homes, summary } = selectList({ parcels, filters: o.filters, zips: o.zips, buildings: o.buildings ?? undefined, onMarket });
    await progress("Saving your files");
    const base = `seller-lists/${o.id}`;
    const stem = `${o.code}-${o.zips.join("-")}`;
    const details = Buffer.from(detailsCsv(homes), "utf8");
    const mailing = Buffer.from(mailingCsv(homes), "utf8");
    await putObject(`${base}/details.csv`, details, "text/csv; charset=utf-8", signal);
    await putObject(`${base}/mailing.csv`, mailing, "text/csv; charset=utf-8", signal);
    const files: OrderFile[] = [
      { kind: "details", name: `${stem}-details.csv`, key: `${base}/details.csv`, size: details.length },
      { kind: "mailing", name: `${stem}-mailing.csv`, key: `${base}/mailing.csv`, size: mailing.length },
    ];
    const price = o.free ? 0 : priceFor(o.zips.length);
    const now = new Date();
    const mail = o.mail;
    o = await repo.transition(orderId, ["building"], {
      status: "delivered",
      statusNote: null,
      homes: homes.length,
      summary,
      files,
      price,
      deliveredAt: now,
      // "Mail it for me": the list price goes on card 1's single bill, so no separate list bill here.
      ...(mail
        ? { mail: { ...mail, drops: [{ n: 1, status: "building" as const, code: o.code, campaignIds: [], cards: 0, copies: 0, listAmount: price, cardAmount: 0, amount: price }] } }
        : price
          ? { payment: { code: o.code, amount: price, status: "awaiting" as const, createdAt: now.toISOString() } }
          : {}),
    });
    if (!o) return; // cancelled while building
    logger.info("seller list delivered", { orderId, code: o.code, homes: homes.length, parcels: parcels.length, mail: !!mail });
    if (mail) {
      // Cards for every home, then Lob proofs; the agent's email comes when the proofs are ready.
      await startFirstDrop(orderId, homes);
      return;
    }
    await notify(o, "delivered");
    if (price) await notify(o, "billed");
  } catch (e) {
    const message = (e instanceof Error ? e.message : String(e)).slice(0, 300);
    logger.warn("seller list build failed", { orderId, attempt, error: message });
    if (attempt < MAX_ATTEMPTS) {
      // Back in line; the worker picks it up again shortly (county data portal hiccups are usually brief).
      await repo.transition(orderId, ["building"], { status: "queued", statusNote: `Attempt ${attempt} didn't finish. Trying again shortly.`, queuedAt: new Date() });
      throw e; // the job queue retries it
    }
    const failed = await repo.transition(orderId, ["building"], { status: "failed", statusNote: `The county records search didn't go through (${message}).` });
    if (failed) await notify(failed, "failed");
  }
}

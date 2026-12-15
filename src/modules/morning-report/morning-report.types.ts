// Shapes of the saved Morning report (morning_reports.data). Built by morning-report.build.ts.
export type ChangeField = "price" | "status" | "liveDate" | "mlsNumber";
export type ReportCounts = { newLeads: number; newListings: number; listingChanges: number; activity: number; needsAttention: number };
export type ReportLead = { id: string; origin: "lofty" | "desk" | "form"; name: string; source: string; agentName: string | null; at: number; status: string; urgent: boolean };
export type MorningReport = {
  date: string;
  windowStart: number;
  windowEnd: number;
  counts: ReportCounts;
  newLeads: ReportLead[];
  newListings: { id: string; address: string; agentName: string; price: string | null; status: string; at: number }[];
  listingChanges: { listingId: string; address: string; agentName: string; field: ChangeField; from: string | null; to: string | null; source: string; at: number }[];
  activity: { listingId: string; address: string; kind: string; title: string; at: number }[];
  needsAttention: { kind: "lead" | "listing"; id: string; label: string; reason: string }[];
};
export type SlackDelivery = { state: "sending" | "sent" | "skipped" | "failed"; at: string; reason?: string };

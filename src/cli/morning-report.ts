// Test DMs use the latest saved time window without claiming scheduled deliveries.
import { closeDb } from "../db/client.js";
import { config } from "../config/index.js";
import { audience } from "../modules/morning-report/morning-report.audience.js";
import { latest, loadInput, memberMessage, reportRoster, run } from "../modules/morning-report/morning-report.service.js";
import { reportingSender } from "../modules/morning-report/morning-report.sender.js";

async function main(args: string[]) {
  const [mode, address] = args;
  if (args.length === 1 && mode === "--scheduled") {
    const result = await run();
    const deliveries = Object.values(result.slack);
    console.log(result.date, result.counts, "Delivery attempts", deliveries);
    if (deliveries.some(d => d.state !== "sent")) process.exitCode = 1;
    return;
  }
  const check = mode === "--check" && args.length === 1;
  const preview = mode === "--preview" && args.length <= 2;
  if (!check && !preview && !(mode === "--to" && address && args.length === 2)) {
    throw new Error("Usage: npm run morning-report -- --check | --preview [EMAIL] | --to EMAIL | --scheduled");
  }
  const roster = await reportRoster();
  const members = audience(roster);
  if (check) {
    console.log("Eligible Hub members:", members.length, "Hub URL:", config.appUrl);
    const sender = await reportingSender();
    console.log("Verified sender:", sender.bot ? "Kohda bot (SLACK_BOT_TOKEN)" : config.slack.reportEmail, "Workspace:", sender.team,
      "Matched recipients:", members.filter(m => sender.matches(m.email)).length);
    return;
  }
  const email = address?.trim().toLowerCase() ?? config.slack.reportEmail;
  if (!email) throw new Error("Give an email: --preview EMAIL.");
  const member = members.find(m => m.email === email);
  if (!member) throw new Error("The email is not an active Hub member eligible for reports.");
  const { report } = await latest();
  if (!report) throw new Error("No saved report. Build one in Morning reports first.");
  const input = await loadInput({ start: report.windowStart, end: report.windowEnd });
  const msg = memberMessage(input, member, roster);
  console.log(report.date, member.role, msg.text);
  if (preview) return;
  const sender = await reportingSender();
  const result = await sender.send(member.email, `Test · ${msg.text}`, [
    { type: "context", elements: [{ type: "plain_text", text: "Test delivery · Latest report window" }] },
    ...msg.blocks,
  ]);
  if (!result.ok) throw new Error(`Slack DM failed: ${result.reason}`);
  console.log("Slack accepted the test DM.");
}

try {
  await main(process.argv.slice(2));
} catch (error) {
  console.error(error instanceof Error ? error.message : "Morning report command failed.");
  process.exitCode = 1;
} finally {
  await closeDb();
}

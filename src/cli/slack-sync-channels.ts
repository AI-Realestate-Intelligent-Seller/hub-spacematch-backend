import "dotenv/config";
import { closeDb } from "../db/client.js";
import { syncChannels } from "../modules/slack/slack.channels.js";
import { teamParam } from "../modules/slack/slack.workspaces.js";

try {
  const team = teamParam(process.argv[2]);
  const apply = process.argv[3] === "--apply";
  const ids = await syncChannels(team, apply);
  console.log(team, apply ? "Processed eligible channels" : "Would join", ids.length, ids);
} finally {
  await closeDb();
}

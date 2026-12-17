import { dmByEmail, workspaceOf, type Block } from "../slack/slack.client.js";
import { allTeams } from "../slack/slack.team.js";
import type { SendResult } from "./morning-report.slack.js";

// Report DMs come from Kohda's bot in every workspace it's in: the hand-set SLACK_BOT_TOKEN one first, then each
// "Add to Slack" workspace. Each person gets one DM, in the first workspace with their Hub email.
export async function reportingSender(slack = { teams: allTeams, find: workspaceOf, dm: dmByEmail }) {
  const workspaces = (await slack.teams()).length;
  if (!workspaces) throw new Error("Kohda isn't in any Slack workspace: set SLACK_BOT_TOKEN or connect one with Add to Slack.");
  return {
    workspaces,
    matches: async (to: string) => Boolean(await slack.find(to)),
    send: (to: string, text: string, blocks: Block[]): Promise<SendResult> => slack.dm(to, text, blocks),
  };
}

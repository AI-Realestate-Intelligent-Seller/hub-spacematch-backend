// npm run coding:setup — creates the Coding desk's AI developer at Anthropic (or updates it when its instructions
// changed in coding.agent.ts) and checks the GitHub tokens. Prints the two ids to put in the backend's settings.
// Free to run: nothing is charged until a task starts.
import { config } from "../config/index.js";
import { anthropic, MODELS, SYSTEM_PROMPT } from "../modules/coding/coding.agent.js";
import { checkGithub } from "./coding-check.js";

const agent = {
  name: "SpaceMatch Hub developer",
  description: "Coding desk: codes one task at a time in the Hub's website, API and Kohda (its AI assistant).",
  model: { id: Object.keys(MODELS)[0], effort: "medium" },
  system: SYSTEM_PROMPT,
  // Its machine is sealed (package registries only), holds no secrets and can't push, so tools run without asking.
  tools: [{
    type: "agent_toolset_20260401",
    default_config: { enabled: true, permission_policy: { type: "always_allow" } },
    configs: [{ name: "web_fetch", enabled: false }, { name: "web_search", enabled: false }],
  }],
};

async function main() {
  const { client } = await anthropic();
  let { agentId, environmentId } = config.coding;
  if (agentId) {
    const { version } = await client.beta.agents.retrieve(agentId);
    await client.beta.agents.update(agentId, { ...agent, version });
    console.log("Updated the AI developer's instructions.");
  } else {
    agentId = (await client.beta.agents.create(agent)).id;
    console.log("Created the AI developer.");
  }
  if (!environmentId) {
    environmentId = (await client.beta.environments.create({
      name: "hub-coding-desk",
      config: { type: "cloud", networking: { type: "limited", allow_package_managers: true } },
    })).id;
    console.log("Created its machine setup.");
  }
  console.log("");
  await checkGithub();
  console.log(`\nPut these in backend/.env and in the backend's Vercel settings (Production):\n\nCODING_AGENT_ID=${agentId}\nCODING_ENVIRONMENT_ID=${environmentId}`);
}

main().catch(e => {
  console.error("Failed:", e instanceof Error ? e.message : String(e));
  process.exitCode = 1;
});

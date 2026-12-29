# The Hub's app pack for Kohda

These files tell standalone Kohda what the Hub is and what it may do here. The Hub sends them to Kohda, so there is no repository to clone.

- `AGENT.md`: who Kohda is in the Hub, the staff roles, and what is always blocked.
- `skills/*.md`: one file per area, with the only API calls Kohda may make there.
- `THEME.md`: the chat's colors.

After any change, run `npm run kohda:pack`. It writes `src/modules/kohda-connect/pack.generated.ts`, which ships with the Hub (`npm run build` does this too). The Hub sends the new files the next time someone opens the chat, or when an admin presses Refresh skills. If they give Kohda more access, an admin approves them first, in Admin > Kohda.

## Slack

An admin adds Kohda to Slack in Admin > Kohda. It answers the same people as the "Who gets the new chat" switch. Kohda's server asks the Hub who someone is and gets a short sign-in for each answer (`kohda-connect.server.ts`).

The Hub also writes in Slack as this bot: the morning report's messages and the Coding desk's threads. `slack: handoff: true` in `AGENT.md` makes Kohda ask the Hub about a new message first. If an admin asks for a change to the Hub, the Hub takes it (`slack.flow.ts`): it posts the plan, the progress and the buttons. Kohda answers everything else. The Hub's older bot (Settings > Slack) is only used for workspaces the new one isn't in, and for threads it already started.

## The old Kohda

The old Kohda still reads its own copy in `kohda/agents/spacematch`. Until it is switched off, make a change in both places. Only `coding-desk.md` differs on purpose: the new chat has no live progress cards.

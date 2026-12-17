# Morning report delivery

The scheduled job runs at 13:30 UTC. It saves the staff report, then DMs each member from the Kohda bot, using the hand-set SLACK_BOT_TOKEN. The DMs go to that workspace only, never to workspaces connected with "Add to Slack". The DMs land in each person's Kohda conversation with a notification. A reply there is an ordinary Kohda chat.

## Connect the sender

1. Kohda's bot already has the scopes reports need: `chat:write`, `im:write`, `users:read` and `users:read.email` (see [slack-app-manifest.yml](./slack-app-manifest.yml)).
2. Make sure SLACK_BOT_TOKEN (`xoxb-…`) is set in the backend environment, and APP_URL is a Hub address recipients can reach.
3. SLACK_REPORT_EMAIL and SLACK_REPORT_USER_TOKEN are no longer needed. They are used only when SLACK_BOT_TOKEN is empty, and then the DMs come from that person's own account (their own copy lands in their self-DM with no notification).
4. Run the checks below from backend. Apply the settings to the deployed backend and redeploy to enable scheduled delivery.

## Commands

- `npm run morning-report -- --check` verifies the sender and reports how many active Hub recipients have matching Slack accounts. No messages are sent.
- `npm run morning-report -- --preview member@example.org` computes a summary using current assignments and the latest saved report window.
- `npm run morning-report -- --to member@example.org` sends one test DM without claiming the daily delivery.
- `npm run morning-report -- --scheduled` runs the daily job immediately. It sends to all eligible matches except those already marked sent, skipped or sending for that Chicago day. Failed deliveries can be retried by running it again.

Admins and ops receive the staff report. Brokers receive their own and approved active agents’ records. Agents receive their own listings, form leads and Lead Desk assignments. Lofty is staff-only except for unique owner matches in broker dashboards. Guests and removed users are excluded. Members without matching Slack emails are skipped. Personal reports link to the Hub or brokerage dashboard because the full report page is restricted to staff.

# Morning report delivery

The scheduled job runs at 13:30 UTC. It saves the staff report, then DMs each member from a separate Slack app, SpaceMatch Reports. The DMs come from that app's own bot, so everyone gets a notification, including whoever installed the app. The regular Slack bot (Coding desk) never sends report DMs.

## Connect the sender

1. Open [Slack apps](https://api.slack.com/apps) and pick the SpaceMatch Reports app, or create one from a manifest using [slack-reporting.yml](./slack-reporting.yml).
2. In OAuth & Permissions, add the Bot Token Scopes `chat:write`, `im:write`, `users:read` and `users:read.email`. In App Home, turn on the Messages Tab (members can read the reports there; replying can stay off). Reinstall the app to the workspace.
3. In the backend environment set SLACK_REPORT_BOT_TOKEN to the Bot User OAuth Token (`xoxb-…`) from OAuth & Permissions. SLACK_REPORT_EMAIL and SLACK_REPORT_USER_TOKEN are no longer needed: they are only used when SLACK_REPORT_BOT_TOKEN is empty, and then the DMs come from that person's own account (their own copy lands in their self-DM with no notification). Keep the token in the backend secret store or the ignored local .env file. Set APP_URL to a Hub address recipients can reach.
4. Run the checks below from backend. Apply the settings to the deployed backend and redeploy to enable scheduled delivery.

## Commands

- `npm run morning-report -- --check` verifies the sender and reports how many active Hub recipients have matching Slack accounts. No messages are sent.
- `npm run morning-report -- --preview member@example.org` computes a summary using current assignments and the latest saved report window.
- `npm run morning-report -- --to member@example.org` sends one test DM without claiming the daily delivery.
- `npm run morning-report -- --scheduled` runs the daily job immediately. It sends to all eligible matches except those already marked sent, skipped or sending for that Chicago day. Failed deliveries can be retried by running it again.

Admins and ops receive the staff report. Brokers receive their own and approved active agents’ records. Agents receive their own listings, form leads and Lead Desk assignments. Lofty is staff-only except for unique owner matches in broker dashboards. Guests and removed users are excluded. Members without matching Slack emails are skipped. Personal reports link to the Hub or brokerage dashboard because the full report page is restricted to staff.

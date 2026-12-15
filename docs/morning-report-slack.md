# Morning report delivery

The scheduled job runs at 13:30 UTC. It saves the staff report and uses a separate Slack user authorization for delivery. The regular Slack bot continues handling its existing conversations. There is no bot fallback for report DMs.

## Connect the sender

1. Sign into the target Slack workspace as the reporting account. Its profile will appear as the author of each message.
2. Open [Slack apps](https://api.slack.com/apps), create an app from a manifest, select the workspace and paste [slack-reporting.yml](./slack-reporting.yml). Install the app in that workspace and approve its user permissions.
3. In the backend environment set SLACK_REPORT_EMAIL to the authorized Slack account’s email and SLACK_REPORT_USER_TOKEN to the User OAuth Token from OAuth & Permissions. Keep the token in the backend secret store or local ignored .env file. Never commit or share it. Set APP_URL to a Hub address recipients can reach.
4. Run the checks below from backend. Apply the settings to the deployed backend and redeploy to enable scheduled delivery.

## Commands

- `npm run morning-report -- --check` verifies the account identity and reports how many active Hub recipients have matching Slack accounts. No messages are sent.
- `npm run morning-report -- --preview member@example.org` computes a summary using current assignments and the latest saved report window.
- `npm run morning-report -- --to member@example.org` sends one test DM without claiming the daily delivery.
- `npm run morning-report -- --scheduled` runs the daily job immediately. It sends to all eligible matches except those already marked sent, skipped or sending for that Chicago day. Failed deliveries can be retried by running it again.

Admins and ops receive the staff report. Brokers receive their own and approved active agents’ records. Agents receive their own listings, form leads and Lead Desk assignments. Lofty is staff-only except for unique owner matches in broker dashboards. Guests and removed users are excluded. Members without matching Slack emails are skipped. Personal reports link to the Hub or brokerage dashboard because the full report page is restricted to staff.

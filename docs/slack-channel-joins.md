# Kohda channel membership

Deploy the backend, then edit the existing Slack app using the changes in
[the manifest](slack-app-manifest.yml). Preserve its real URLs. Add bot scopes
`channels:read` and `channels:join`, subscribe to the bot event `channel_created`,
and reinstall in each authorized workspace. For Hub installations, reconnect via
Add to Slack to refresh the stored token. The existing OAuth callback can resend
welcome DMs. For manual installations, update SLACK_BOT_TOKEN if Slack rotated it.

Create a public test channel and check membership, then mention Kohda.
Kohda only replies to mentions in channels. Joining expands the channels accessible
under the existing history permission. Private, archived and externally shared
or pending Slack Connect channels are skipped at join time. Later changes to
channel sharing do not automatically remove Kohda.

## Existing channels

From the backend directory with the target database and Slack installation
configured, replace T12345 with the Slack workspace ID. Preview first.

```sh
npm run slack:sync-channels -- T12345
npm run slack:sync-channels -- T12345 --apply
```

The preview lists eligible IDs. Applying scans again and checks visibility before
each join. If interrupted or rate limited, rerun after Slack's cooldown.
Existing memberships are skipped. The sync also covers missed creation events.

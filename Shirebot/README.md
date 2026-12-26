# Community Bot (discord.js v14)

## Install
1. Install Node.js **22.13 or newer**.
2. `npm install`
3. Copy `.env.example` to `.env` and fill in `DISCORD_TOKEN`, `CLIENT_ID`, `OWNER_ID`.
4. `npm run deploy` (registers slash commands; run again after changing commands)
5. `npm start`

## Discord Developer Portal (discord.com/developers/applications)
1. New Application. Copy the **Application ID** into `CLIENT_ID`.
2. Bot tab: Reset Token, copy into `DISCORD_TOKEN`. Never share it.
3. Bot tab: turn on **Server Members Intent** and **Message Content Intent**. Without them the bot will not log in.
4. OAuth2 → URL Generator: scopes `bot` and `applications.commands`. Permission **Administrator** is the easy choice.
   For least privilege instead pick: View Channels, Send Messages, Embed Links, Attach Files, Read Message History,
   Add Reactions, Use External Emojis, Manage Messages, Manage Channels, Manage Roles, Manage Server,
   Change Nickname, Kick, Ban, Moderate Members, Mute Members, Deafen Members, Connect, Create Invite, Mention Everyone.
5. Invite the bot, then **drag its role above** every role it should moderate or assign.
6. Your user ID for `OWNER_ID`: enable Developer Mode in Discord, right-click your name, Copy User ID.

## First setup in your server
    /prefix set prefix:sex
    /config modlog channel:#mod-log
    /status set status:idle
    /status activity type:watching text:the server
    /status activity type:streaming text:Live now url:https://twitch.tv/yourname
    /voice setup channel:<voice channel>   then  /voice join
`offline` shows the bot as invisible while it keeps working. Status is the same in every server, so only the owner can change it.

## Buttons, dropdowns and reaction roles
    /embed create name:roles
    /embed set name:roles property:title value:Pick your roles
    /embed set name:roles property:image attachment:<upload>
    /embed button name:roles label:Gamer role:@Gamer emoji:🎮
    /embed button name:roles label:Website url:https://example.com
    /embed dropdown name:roles role:@Artist
    /embed preview name:roles
    /embed send name:roles channel:#roles

    /reactionrole add message:<message link> emoji:⭐ role:@Member channel:#roles
    /selfrole add role:@Gamer     then  /selfrole panel style:dropdown

## Prefix commands
Same names as slash commands, e.g. `sex ban @member spam`, `sex ping`, `sex serverinfo`,
`sex timeout @member 10m reason`. A word prefix needs a space after it.
Put quotes around multi-word values that are not last, and use `name:value` for optional settings:
`sex poll "Best pet?" cat | dog`, `sex say hello channel:#general`,
`sex status activity streaming "My stream" url:https://twitch.tv/name`

## Hosting
The bot needs an always-running process **and a disk that survives restarts** (`data/` holds the database and uploaded images).
- VPS (recommended): `npm i -g pm2 && pm2 start index.js --name bot && pm2 save && pm2 startup`
- Container hosts: mount a persistent volume and point `DB_PATH` at it.
- Free web hosts (for example Render's free tier) usually sleep when idle and erase local files on restart.
  The keep-alive server answers on `PORT`; an uptime monitor can ping it, but it cannot stop files being erased.
- Voice needs outbound UDP, which some hosts block.
Run only **one** copy of the bot per token.

## Dashboard (optional)
Set `CLIENT_SECRET` and `DASHBOARD_URL`, add `<DASHBOARD_URL>/dashboard/callback` under OAuth2 → Redirects,
then open `<DASHBOARD_URL>/dashboard`. Use HTTPS in public. Only server Administrators can manage a server.
It edits settings and embed text and images, and shows moderation records, open tickets and giveaways.
Publishing panels, role buttons, reaction roles and giveaway actions are done with commands.

## Testing
`npm test` runs offline checks. Then in a private test server, with a second account:
- warn, timeout, kick the second account; try moderating someone above you (should be refused)
- send repeated messages with automod enabled
- publish an embed with a role button; open, claim, close, reopen and delete a ticket
- submit a confession with review on; approve it
- run a 1 minute giveaway, restart the bot halfway, confirm it still ends
- star a message; join via an invite and check `/invite stats`
- `/voice join`, restart the bot, confirm it rejoins

## Folder structure
    index.js             login + keep-alive server
    deploy-commands.js   slash command registration
    src/client.js        intents and events
    src/registry.js      slash + prefix command handling
    src/db.js            database schema, initialisation, default settings
    src/util.js          permissions, hierarchy, embeds, logging
    src/commands/        moderation, server, utility, config
    src/community/       embeds, greet, tickets, roles, giveaway, starboard, confession
    src/automod.js       automod and sticky messages
    src/voice.js         silent 24/7 voice
    src/dashboard.js     web dashboard
    test/bot.test.js     offline tests

## Limits you should know
- A bot cannot let a member do something Discord forbids: `/react` makes the **bot** add the reaction for approved members.
- Welcome "backgrounds" are the large embed image; the avatar is a thumbnail, not drawn onto the picture.
- Invite attribution is a best guess. Vanity links and simultaneous joins can be "unknown"; "fake" means account under 7 days old.
- Confessions are anonymous in Discord, but the database stores the author ID (for cooldowns and blocking).
  Whoever can read the database file can see it, so tell your members.
- Locks do not stop administrators, or roles/members with their own explicit Send Messages allow.
- `/restore` restores channel settings, never deleted messages. `/purge` cannot bulk delete messages over 14 days old.

<center><img src="https://cdn.discordapp.com/attachments/349356606883889152/616414555639382016/Logger.png" />
<a href="https://discordbots.org/bot/298822483060981760" >
  <img src="https://discordbots.org/api/widget/298822483060981760.svg" alt="Logger" />
</a>
</center>

## Logger's official instance closed 04/05/2024, but can still be selfhosted and modified by users. 

## Port status (this branch)

This branch moves Logger from the eris library to discord.js, ahead of a public Docker image
(`werewolfboy13/logger` on Docker Hub, no login needed). All seven discord.js port steps, the
former Patreon features (`/features`, `/ignoreuser`, who-deleted audit lookup, bigger `/archive`,
and encrypted image logging), the Docker/compose setup, and the CI publishing workflow are done.
Only live test-server verification and tagging the first public image (`v3.4.0`) remain.

| Step | What it covers | Status |
|---|---|---|
| 1 | Client, startup, shutdown, health check | Done |
| 2 | Sending logs through webhooks, caches, how users are shown | Done |
| 3 | Message logs: deleted, edited, bulk deleted | Done |
| 4 | Member, ban, role, channel, server and invite logs | Done |
| 5 | Voice and emoji logs | Done |
| 6 | Slash commands and `/setup`, new `/reset` and `/status` | Done |
| 7 | Remove eris | Done |
| — | Former Patreon features as normal settings | Done |
| — | Docker image, compose file, setup guide, CI & publishing | Done: Dockerfile, compose files, [setup guide](docs/SELFHOST.md), [CI setup](docs/SETUP.md) and workflow done; ready for live check & `v3.4.0` release |

The first usable image is planned after step 6, roughly two to three weeks out (as of
2026-12-04). The full plan is in [docs/plan/PLAN.md](docs/plan/PLAN.md).

Logger is a powerful [Discord](https://discordapp.com) bot meant to give staff members oversight over the various actions taking place in their server. Come talk about it in the server [Logger's Lounge](https://discord.gg/ed7Gaa3).

## Installation

See [docs/SELFHOST.md](docs/SELFHOST.md): running with Docker (Postgres and Redis included), building
from source, backups, updating, running without Docker, and moving from upstream's
`docker-compose.yml`. Until the image is published, build from source as the guide describes.

## Support/Communication
Join the community to talk about contributions and potential help at [Logger's Lounge](https://discord.gg/ed7Gaa3).

## Contributing
Pull requests are welcome as long as it follows the following guidelines:
1. Is your idea really one that a large group of moderators would like?
2. Is your idea scalable?
3. Will your idea cause the bot to hit it's global ratelimit?
4. Have you proposed it in my [support server?](https://discord.gg/ed7Gaa3)

If you have done all of the above steps, then open a pull request and I will review it eventually. Run the styleguide (standard-js) against your code with `npx standard --fix ./`.

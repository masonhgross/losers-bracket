# Losers' bracket

A live consolation bracket for the bottom six teams of an ESPN fantasy football league, with scores pulled from ESPN automatically.

- **Round 1:** #7 v #10, #8 v #9. Winners are safe; #11 and #12 have a bye.
- **Round 2:** loser of 7 v 10 plays #11, loser of 8 v 9 plays #12. Winners are safe.
- **Final:** the two Round 2 losers meet. The loser finishes last.

Each matchup compares the two teams' ESPN scores for that week, whoever ESPN has them playing. Seeds come from the final regular-season standings. If a final score is tied, the lower seed (bigger number) takes the loss.

## How it works

`.github/workflows/update.yml` runs every 5 minutes during NFL game windows and hourly otherwise. It runs `scripts/fetch.mjs`, which reads ESPN's fantasy API and writes `site/data/<leagueId>.json`, then publishes `site/` to GitHub Pages. The page refreshes itself every minute.

Links to share:

- `https://<github-user>.github.io/<repo>/?league=1339872539`
- `https://<github-user>.github.io/<repo>/?league=1053226476`

## Setup

1. **Turn on Pages:** repo Settings → Pages → Build and deployment → Source: **GitHub Actions**.
2. **Private leagues only, add your ESPN cookies:** on fantasy.espn.com, while logged in, open the browser's developer tools → Application (Chrome) or Storage (Firefox/Safari) → Cookies → `https://fantasy.espn.com`. Copy the values of `espn_s2` and `SWID`. In the repo go to Settings → Secrets and variables → Actions → New repository secret, and add them as `ESPN_S2` and `SWID`. The cookies last about a year; replace them if ESPN starts refusing.
3. **Run it once:** Actions → *Update bracket from ESPN* → Run workflow. The log lists each league's seeds 7–12 and their scores.

## Adjusting

In `config.json`, each league can take:

- `"weeks": [15, 16, 17]`: which ESPN matchup periods are rounds 1–3. By default, the three weeks after the regular season.
- `"seeds": {"7": 4, "8": 11, ...}`: override seeds using ESPN team ids.
- `"finalWeeks": [17]`: mark a week final if ESPN hasn't yet.

Run locally with `node scripts/fetch.mjs` (Node 20+), plus `ESPN_S2` and `SWID` in the environment for private leagues.

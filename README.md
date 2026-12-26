# Kings 84

**Every Los Angeles Kings skater: what they have done, what it projects to over 84 games, and how their ice time is changing.**

### [Open Kings 84](https://mikeiem.github.io/Kings-84/)

- **Dashboard:** actual goals, assists, points and plus/minus beside the 84-game pace, in a table you can sort by any column
- **Ice time:** last game, last 3, 5, 10 and 20 against the season average, with up, down or steady trends
- **Player pages:** projections with the sum shown, charts, situational ice time and the full game log
- **Compare:** two to four players side by side
- **Team usage:** who is gaining and losing ice time, power-play and penalty-kill time
- **Historical seasons:** every season back to 2010-11

Projected = actual ÷ games played × target. The target defaults to 84 and can be 82, 88, the season's length or your own number. These are straight-line projections, not predictions.

## Where the numbers come from

| Source | Used for |
|---|---|
| NHL schedule, rosters and player game logs | Games, goals, assists, points, plus/minus, shots, ice time |
| NHL Event Summary reports | Even-strength, power-play and penalty-kill time, hits, blocks, face-offs, giveaways, takeaways |
| [MoneyPuck.com](https://moneypuck.com/data.htm) | Expected goals and zone starts |

The NHL does not allow other web pages to read its data directly, so a scheduled GitHub Action (`.github/workflows/update.yml`) runs `scripts/update.mjs` and saves the results in `data/`. It runs about every half hour on game nights. Each run adds up the game logs and compares them with the NHL's own season totals.

The page itself is one file, `index.html`, with no libraries and no build step. Settings stay in your browser.

## Credits

Statistics, photos and logo come from the NHL. Expected goals data from MoneyPuck.com. Typeface: Barlow, SIL Open Font License 1.1. This is an unofficial fan page, not connected with the Los Angeles Kings or the National Hockey League.

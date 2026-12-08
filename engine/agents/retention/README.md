# Retention agent

Every Monday morning it pulls attendance from Mariana Tek and builds two lists:

- **New:** first-ever checked-in class in the last 7 days
- **Dropped off:** checked in at least once in the last 60 days, but no class in 15+ days

The lists go to a Google Sheet, a phone-friendly panel where staff call, text or
email each person and log what happened, and a summary email to whoever's on
`REPORT_TO`. Notes and statuses carry over from week to week.

It's built in Google Apps Script, so it runs inside the client's Google account.
There's no server to host and no member data in this repo.

| File | What it does |
|---|---|
| `apps-script/MarianaTek.gs` | Read-only Mariana Tek connector (sessions, reservations, lifetime counts) |
| `apps-script/Retention.gs` | The rules for new and dropped off. No network, so it can be tested |
| `apps-script/Report.gs` | Weekly run, sheet tabs, summary email, panel endpoints, `setup()` |
| `apps-script/panel.html` | The panel |
| `test/harness.js` | Runs all of it in Node against a fake Mariana Tek and a fake sheet |

## How it decides

- A visit means a **checked-in** reservation. Bookings and no-shows don't count.
- Private lessons are left out. They're matched by `PRIVATE_MATCH`, which defaults to `private`.
- "New" is checked against each candidate's full history, so someone coming back after six months isn't labelled new.
- Dropped-off members who've already booked again stay on the list, tagged **Booked**, so nobody calls them for nothing.
- The dropped-off list is sorted with regulars first, by classes in the last 60 days.

## Setup (about 15 minutes, once)

Do this signed in as **Gauntlet's** Google account so the sheet and the weekly email belong to the business.

1. Create a Google Sheet named **Gauntlet Retention**. Go to Extensions → Apps Script.
2. Make one script file per `.gs` file here and paste in each one. Add an HTML file named `panel` and paste in `panel.html`. In Project Settings, tick "Show appsscript.json" and replace its contents with `appsscript.json`.
3. Project Settings → Script Properties:

   | Property | Value |
   |---|---|
   | `MT_API_KEY` | a **read-only** Admin API key from Mariana Tek |
   | `MT_SUBDOMAIN` | `gauntletfitness` |
   | `MT_LOCATION` | `48717` |
   | `REPORT_TO` | Paul's and David's emails, comma-separated |
   | `LAPSE_DAYS` / `NEW_WINDOW_DAYS` / `LOOKBACK_DAYS` | optional: 15 / 7 / 60 |

4. Run `setup` once from the editor and approve the permissions. This schedules the run for Mondays between 7 and 8am.
5. Run `runRetention` once. The sheet should fill in and the summary email should arrive.
6. Deploy → New deployment → Web app. The settings come from `appsscript.json`: execute as the user accessing it, open to anyone with a Google account. Copy the URL and add it to Paul's home screen.
7. **Share the sheet** with each person who should use the panel, as Editor. Sharing is the lock: the panel runs as whoever opens it, so anyone the sheet isn't shared with gets an access error and sees no data.

## Phases

1. **Now:** lists, panel, sheet and weekly summary. Staff reach out themselves.
2. **Next:** email drafts from `packs/gauntlet/knowledge/retention-emails.md`. These go only to opted-in members, show in the panel as cards, and each one is sent only after someone approves it. Turned on with `AUTO_EMAIL=on` once Paul signs off on the templates.
3. **Later:** measure the result. Track who came back within 30 days of being contacted. That's the pack's `primary_metric`.

## Test

```
node engine/agents/retention/test/harness.js
```

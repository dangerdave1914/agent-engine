# Retention agent

Every Monday morning it pulls attendance from Mariana Tek and builds two lists:

- **New:** first-ever checked-in class in the last 7 days
- **Dropped off:** checked in at least once in the last 60 days, but no class in 15+ days

Staff work the lists in the **Gauntlet Coach app, under Members → Outreach**. To get in, they sign in with Google and have to be on the app's `RETENTION_STAFF` list. From there they can:

- call or text each person, or log how it went with a note
- review the email drafts the agent wrote, edit them, and approve them

Every email waits for a person to approve it, and it goes out signed with that person's name. The Google Sheet is the record behind the app, and a summary email goes to `REPORT_TO`.

It's built in Google Apps Script, so it runs inside the client's Google account. There's no server to host, and no member data is stored in this repo.

| File | What it does |
|---|---|
| `apps-script/MarianaTek.gs` | Read-only Mariana Tek connector: sessions, reservations, lifetime counts |
| `apps-script/Retention.gs` | The rules for "new" and "dropped off". It makes no network calls, so it can be tested |
| `apps-script/Report.gs` | The weekly run, the sheet tabs, the staff summary and `setup()` |
| `apps-script/Drafts.gs` | Email drafts, templates, sending rules and unsubscribe |
| `apps-script/Bridge.gs` | The coach app's API (needs the secret) and the unsubscribe page |
| `test/harness.js` | Runs everything in Node against a fake Mariana Tek and a fake sheet |

## How it decides

- A visit means a **checked-in** reservation. Bookings and no-shows don't count.
- Private lessons are left out. They're matched by `PRIVATE_MATCH`, which defaults to `private`.
- "New" is checked against each candidate's full history, so someone coming back after six months isn't labelled new.
- Dropped-off members who've already booked again stay on the list, tagged **Booked**, so nobody calls them for nothing.
- The dropped-off list is sorted with regulars first, by classes in the last 60 days.

## Setup (about 20 minutes, once)

Do this signed in as **Gauntlet's** Google account, so the sheet and the outgoing email belong to the business.

1. Create a Google Sheet named **Gauntlet Retention**, then open Extensions → Apps Script.
2. Make one script file for each `.gs` file here and paste it in. In Project Settings, tick "Show appsscript.json" and replace that file with `appsscript.json`.
3. Project Settings → Script Properties:

   | Property | Value |
   |---|---|
   | `MT_API_KEY` | a **read-only** Admin API key from Mariana Tek |
   | `MT_SUBDOMAIN` / `MT_LOCATION` | `gauntletfitness` / `48717` |
   | `REPORT_TO` | Paul's and David's emails, comma-separated |
   | `COACH_APP_URL` | the coach app link, used in the summary |
   | `GYM_ADDRESS` | the street address, which goes in every member email |
   | `REPLY_TO` | where member replies should land, for example the front desk inbox |
   | `MEMBER_EMAIL` | leave it `off` until Paul has approved the templates |

4. Run `setup` once and approve the permissions. It creates the tabs, seeds the two email templates as **unapproved**, schedules Mondays at 7–8am, and generates `BRIDGE_SECRET`.
5. Deploy → New deployment → Web app, with Execute as **Me** and access set to **Anyone** (the settings in `appsscript.json`). Copy the `/exec` URL.
6. In the coach app's settings on DigitalOcean, set `RETENTION_URL` to that URL and `RETENTION_SECRET` to the `BRIDGE_SECRET`. Then set up Google sign-in as the coach app's README describes.
7. Run `runRetention` once to fill the lists.

**Turning on member email (Paul):** edit the wording in the **Templates** tab, tick **Approved** next to each template, then set `MEMBER_EMAIL` to `on`. Even after that, each email still needs someone to tap Approve & send in the app.

Rules every send has to pass: the member has an email address, isn't marked Not interested or Do not contact, hasn't unsubscribed, and has opted in to email in Mariana Tek. A missing opt-in counts as no; setting `REQUIRE_OPT_IN=off` changes that, but it's Paul's call. Each email also has to include the gym address and an unsubscribe link. Nobody can send the same reason email to the same person twice within 30 days.

## Phases

1. **Done:** the weekly lists, the Outreach module in the coach app, the contact log, and email drafts that send only after someone approves them.
2. **Next:** measure results. Track who comes back within 30 days of being contacted; that's the pack's `primary_metric`.

## Test

```
node engine/agents/retention/test/harness.js
```

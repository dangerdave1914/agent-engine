# Diagnostic portal

David's pipeline for new clients: checklist → staged questionnaire → client profile → build.

```
1. Claude writes the checklist      engine/diagnostics/clients/<slug>.json   (format: schema.md)
2. David pastes it into the portal  Dashboard → New client
3. Client gets a private link       Stage 1 (pre-session) opens first
4. Client answers                   type, tap the 🎤, or talk it through with their own AI
5. David releases the next stage    after the session (or it opens automatically)
6. Profile collects everything      answers + David's private notes + session notes + requests
7. Export Markdown                  commit to the client's repo and point the build at it
8. The link stays open              "Got a new idea or problem?" keeps sending new pain points to David
```

## What the client sees
- One part at a time, with Save and finish later and Submit this part.
- 🎤 on every text answer (browser speech-to-text). If the browser blocks it, the buttons hide and the page points to keyboard dictation.
- **Answer with your own AI:** copy a prompt into ChatGPT, Claude, Gemini or any other app, answer out loud in its voice mode, and paste its reply back. The answers fill into the form for review, and nothing is saved until the client taps Submit or Save.
- **Got a new idea or problem?** is always available, even after the diagnostic is done. Each request emails David and lands on the client's profile.
- **Connect your AI to David:** a short prompt the client saves in their AI's memory, so future pain points get written up and sent through the same link.
- Never shown: anything under `internal` in the checklist.

## What David sees (dashboard)
- A list of clients, each with a status (waiting on client / waiting on you / complete).
- Each client's profile: every answer by stage, a **Release to client** button for locked stages, private notes, session notes, requests (with Mark done), and recent activity.
- **Copy client link**, **Email link** (only if the checklist has `client.email`; it asks before sending), and **Export Markdown**.
- An email to David whenever a stage is submitted or a request comes in.

## Setup (once, about 15 minutes, signed in as David's Google account)
1. Create a Google Sheet named **Client Diagnostics**, then open Extensions → Apps Script.
2. Create these files and paste in their contents: `Logic.gs`, `Code.gs`, `Form.html`, `Admin.html`, `Styles.html`. For the HTML files, use + → HTML and name them `Form`, `Admin` and `Styles`. In Project Settings, tick "Show appsscript.json" and replace that file with `appsscript.json`.
3. Optional: Project Settings → Script Properties → set `OWNER_NAME` (defaults to David Clark).
4. Select `setup` in the toolbar, click Run, and approve the permissions. It creates the tabs, an `ADMIN_KEY`, and sets `OWNER_EMAIL` to your account.
5. Deploy → New deployment → Web app. Set Execute as to **Me** and Who has access to **Anyone**. Copy the `/exec` URL.
6. Your dashboard is `<exec URL>?admin=<ADMIN_KEY>` (the key is in Script Properties). Bookmark it and don't share it: anyone with that URL can see every client.
7. When you change code later: Deploy → Manage deployments → edit → Version: New version, so the URL stays the same.

## New client
1. Ask Claude: *"Make a diagnostic checklist for <client> in engine/diagnostics/schema.md format,"* plus what you know about them.
2. Claude commits `clients/<slug>.json`. Copy its contents.
3. Dashboard → New client → paste → Create. Errors are listed if anything is off.
4. Copy the client link and text it to them, or email it from the profile.

## Privacy
- Answers live in David's Google Sheet: this is diagnostic info about the client's business, not their customers' data. Ask clients not to include customer names, card numbers or account details.
- The client link is a long random token. Anyone with it can view and answer that client's questionnaire, so send it only to the client.
- The "Answer with your own AI" option runs in the client's own AI account, under their own terms. The page says so, and it's optional.

## Test
```
node engine/diagnostics/test/harness.js
```
Runs the server code in Node against a fake sheet and fake mail: validation, staging, required fields, release, the AI-reply parser, requests and the Markdown export.

# Client intake portal

David's pipeline for new clients: checklist → staged questionnaire → client profile → build.
It runs on **Cloudflare Workers + D1** (worker name `client-intake`, database `client-intake`).

```
1. Client arrives                   signs up at the main link, or David taps New client → Quick add
                                    (both start on the general questionnaire in worker/src/templates.js)
2. Optional: tailored questions     Claude researches the business and writes clients/<slug>.json (schema.md);
                                    paste it via New client → Paste tailored questions, or Replace questions on a profile
3. Client gets a private link       https://<worker>/c/<token>   Stage 1 (pre-session) opens first
4. Client answers                   type, tap the 🎤, or talk it through with their own AI
5. David releases the next stage    after the session (or it opens automatically)
6. Profile collects everything      answers + private notes + session notes + requests + activity
7. Export Markdown                  commit to the client's repo and point the build at it
8. The link stays open              "Got a new idea or problem?" keeps sending new pain points
```

## Layout
```
worker/
  wrangler.toml        worker config + D1 binding
  schema.sql           database tables (safe to re-run)
  src/index.js         entry: bundles the pages
  src/app.js           routes, client + admin API, login, email
  src/logic.js         pure logic: validation, stages, AI prompt + reply parser, Markdown
  src/pages/*.html     form (client), admin (dashboard), login, home, styles, shim
clients/<slug>.json    one checklist per client
test/harness.mjs       runs the worker against local SQLite (21 checks)
```

## One-time setup (Cloudflare dashboard, about 5 minutes)
The database already exists and has its tables. Fuad is already loaded.

1. **Connect the repo.** Workers & Pages → **Create** → **Import a repository** → GitHub → `dangerdave1914/agent-engine`.
   - Project name: `client-intake`
   - Root directory / path: `engine/diagnostics/worker`
   - Build command: leave empty. Deploy command: `npx wrangler deploy`
   - Branch: `main`
2. **Set your password.** After the first deploy, open the worker → **Settings → Variables and Secrets → Add** → type **Secret**, name `ADMIN_KEY`, value = a long password only you know. Save; it redeploys.
3. **Open the dashboard:** `https://client-intake.<your-subdomain>.workers.dev/admin`, log in with that password. You stay logged in for 90 days on that device.

From then on, every push to `main` that touches the worker deploys automatically.

### Email alerts with answer transcripts
When a client submits a part, you get an email with every question and their answer, plus an **Open profile** button. New requests come the same way.
1. Sign up free at resend.com with **dangerdave1914@gmail.com** (alerts can only go to your Resend login email until you verify a domain).
2. In Resend: **API Keys → Create API key** (Sending access). Copy it.
3. In Cloudflare: client-intake → **Settings → Variables and Secrets → Add** → type **Secret**, name `RESEND_API_KEY`, paste the key. Save.

The first alert may land in spam; mark it "Not spam" once. To email clients their link from the dashboard, verify a domain in Resend and add `MAIL_FROM` (e.g. `David Clark <intake@yourdomain.com>`).

## New clients
- **Public sign-up:** `https://client-intake.dangerdave1914.workers.dev/` is a sign-up page. People enter name, business, email or phone and what they need, are added automatically (marked **Signed up**), go straight to "Before we meet", and you get a Polysapio email. A hidden honeypot field and a limit of 5 sign-ups per connection per hour keep bots out.
- **Quick add (dashboard):** name, business, email, phone, private notes. No JSON.
- **Tailored questions:** for a business with a web presence, send Claude their site; it writes a researched questionnaire. Paste it with **Paste tailored questions** (new client) or **Replace questions** (existing client; answers and submitted parts are kept where stage ids match).

### Tailored questionnaire (detail)
1. Ask Claude: *"Make a diagnostic checklist for <client> in engine/diagnostics/schema.md format,"* plus what you know.
2. Claude commits `clients/<slug>.json` and can insert it into the database for you, or you paste it in Dashboard → New client.
3. On the client's profile, **Copy client link** and text it to them.

## What the client sees
- One part at a time, with Save for later and Submit this part.
- 🎤 on text answers (browser speech-to-text; hides itself where unsupported, and the page points to keyboard dictation).
- **Answer with your own AI:** copy a prompt into ChatGPT, Claude or Gemini, answer by voice, paste the reply back; the form fills in for review. Nothing is saved until Save or Submit.
- **Got a new idea or problem?** anytime, even after the diagnostic.
- **Connect your AI to David:** a prompt to save in their AI so future pain points come back through the link.
- Never shown: anything under `internal` in the checklist.

## Privacy and security
- Client links are long random tokens. Anyone with a link can answer that questionnaire, so send it only to the client. Pages send `Referrer-Policy: no-referrer` so links don't leak to other sites.
- The dashboard needs `ADMIN_KEY`; the login cookie is HttpOnly, Secure, SameSite=Strict. Changing `ADMIN_KEY` logs every device out.
- Answers are about the client's business, not their customers. Ask clients not to include customer names, card numbers or account details.
- "Answer with your own AI" runs in the client's own AI account, under their terms. It's optional and labeled.

## Test
```
cd engine/diagnostics/worker && npm install && npm test
```

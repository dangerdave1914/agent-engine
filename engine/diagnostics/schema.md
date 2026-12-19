# Diagnostic checklist format

Each new client gets one checklist file: `engine/diagnostics/clients/<slug>.json`.
Claude writes it from what David says about the client. The portal (Cloudflare Worker) turns it into a staged questionnaire.
The `//` comments below are explanation only; real files are plain JSON.

```json
{
  "version": 1,
  "client": {
    "slug": "fuad-shunnarah",          // lowercase-with-dashes, unique
    "name": "Fuad",                     // what the questionnaire calls them
    "business": "Shunnarah Flooring",
    "email": "",                        // optional; used by "Email link"
    "repo": ""                          // optional; where the build will live
  },
  "stages": [
    {
      "id": "pre",                      // unique within the checklist
      "title": "Before we meet",
      "intro": "Shown at the top of this stage.",
      "unlock": "start",                // start | auto | manual (see below)
      "sections": [
        {
          "id": "systems",
          "title": "Your tools today",
          "questions": [
            {
              "id": "accounting",       // unique within the checklist
              "type": "choice",         // text | long | number | yesno | choice | multi
              "label": "What do you use for invoicing?",
              "help": "Optional hint under the question.",
              "options": ["QuickBooks", "Square", "Spreadsheet", "Paper", "Other"],
              "required": true
            }
          ]
        }
      ]
    }
  ],
  "internal": {                         // NEVER shown to the client
    "goal": "What David wants out of the session.",
    "prep": ["Things to bring or check"],
    "notes": ["Observations, e.g. a mismatch on their website"],
    "agent_fits": { "sales": "…", "invoicing": "…" },
    "wrapup": ["Closing steps"]
  }
}
```

## Stage unlock rules
- `start`: open as soon as the client gets the link. Exactly one stage, the first one, uses this.
- `auto`: opens automatically once the stage before it is submitted.
- `manual`: stays locked until David taps **Release** on the client's profile (for example, after the live session).

## Question types
| type | Shows as | Answer stored as |
|---|---|---|
| `text` | one-line box | text |
| `long` | paragraph box | text |
| `number` | number box | text of the number |
| `yesno` | Yes / No buttons | `Yes` or `No` |
| `choice` | pick one (`options` required) | the option |
| `multi` | pick any (`options` required) | options joined with `; ` |

`choice` and `multi` add an "Other" text box automatically when an option is named `Other`.

## Generating a checklist (ask Claude)
> Make a diagnostic checklist for <client> in `engine/diagnostics/schema.md` format. Here's what I know: <notes>. Stage 1 is pre-session, the rest after.

Rules for Claude:
1. Client-facing wording only in `stages`: plain language, one question per item, no jargon, nothing about pricing.
2. Everything David-only (prep, observations about their site or business, agent ideas) goes in `internal`.
3. Stage 1 is short (5–10 minutes): the tools they use, the basics, and what to have ready for the session.
4. Every id is unique. Mark `required` only on questions the build actually depends on.

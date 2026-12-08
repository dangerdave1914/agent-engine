# Engine agents

Each agent is generic and reads its behavior from the active pack's `pack.yaml` under `agents.<name>`.

| Agent | Job | Reads | Writes |
|---|---|---|---|
| intake | Front desk on the landing page: qualify and book. Never sells. | knowledge/faq, approved-claims | vault: lead, booking |
| email | Follow-ups and nurture sequences | knowledge/, vault lead stage | panel cards |
| sms | Scheduling and short FAQ replies (opt-in only) | knowledge/faq, vault consent | panel cards |
| ad-creative | Hooks, copy and video ad scripts | approved-claims, forbidden-claims, last ops log | panel cards |
| ad-analyst | Weekly performance, optimized for the pack's `primary_metric` | ad platform reports, vault outcomes | vault report (aggregate only) |
| ad-strategist | Next tests and budget proposals | analyst report, ops history | panel cards, ops log |
| video-script | Short-form scripts in the owner's voice | knowledge/, approved-claims, top performers | panel cards |
| briefer | Turns any lead thread into a briefing for the owner, with every claim linked to its source message | vault messages, approved-claims | panel briefing (not stored in repo) |
| video-packager | Title, description, tags, disclaimer; format choice | approved script, pack.brand | panel card -> publish |
| retention | Weekly lists of new members and members who dropped off, for staff to reach out (see `retention/`) | booking system attendance (read-only), vault contact log | vault sheet, panel list, staff summary email; member email drafts as panel cards (phase 2) |

## Shared contract
Every agent:
1. loads base guardrails, then pack guardrails
2. checks `pack.status` (sandbox vs live)
3. checks its own `enabled` and `approval` settings
4. self-checks each output against approved and forbidden claims before creating a card

# Panel approval flow

Every outbound item is a **card** on the panel and moves through these states:

`draft -> needs_review -> approved -> scheduled -> sent/published -> measured`

Rejected cards go back to `draft` with the reviewer's note, which the agent uses on the next try.

## Approval levels (set per agent in pack.yaml)
- `human` — every item needs a tap (default for everything at first)
- `auto_low_risk` — scheduling and FAQ replies send automatically; everything else is `human`
- `auto` — no review. **No pack starts here.** Promote an agent only after 30+ approved items with no edits.

## Card types
| Card | Created by | Actions |
|---|---|---|
| Email draft | email | Approve / Edit / Reject |
| SMS reply | sms | Approve / Edit / Reject |
| Ad creative set | ad-creative | Approve per variant |
| Budget change | ad-strategist | Approve / Reject (always `human`) |
| Video script | video-script | Approve / Edit / Reject |
| Video package | video-packager | Choose Short / Full / Both / Reel, then Publish |
| Weekly report | ad-analyst | Read only |
| Thread briefing | briefer | Brief / Full / Verbatim / Listen (see briefings.md) |

## Video pipeline
script approved -> owner films -> uploads the file to the panel -> packager writes title, description, tags and disclaimer -> owner picks the format -> publish
- YouTube: Data API v3 (`videos.insert`). The project starts **private-only** until it passes YouTube's API compliance audit; until then, uploads go up private and the owner makes them public in the YouTube app.
- Shorts: vertical, 3 minutes or less. There's no API flag; the format is what makes it a Short.
- Instagram Reels: Meta Graph API, connected separately.

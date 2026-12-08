# Services menu (internal)

The client-facing version is in the shared Claude doc "AI Integration Services". This file holds the internal notes: pricing logic, capacity and what each service maps to in the codebase.

## Menu
| # | Service | Pricing model | Starting price | Floor (don't go below) | Maps to |
|---|---|---|---|---|---|
| 1 | Diagnostic | Free (later: paid, credited to setup) | $0 | — | `packs/david-agency` intake |
| 2 | Custom Tools | Per project | $___ | $___ | Gauntlet/Spartan/Ya Boi app pattern, Fit 5 |
| 3 | Growth Engine | Setup + monthly | $___ + $___/mo | $___ + $___/mo | `engine/` + a client pack |
| 4 | Team Training | Per session | $___ | $___ | — |
| 5 | Retainer | Monthly | $___/mo | $___/mo | ops log + maintenance |

Pass-through: the client pays software, AI usage and ad spend on their own accounts.

## Rules
- Adjust the **scope**, not the price. Every client starts from the menu price.
- Founding clients: discount in exchange for a case study and a written 90-day price review.
- Setup fees: 50% at start, 50% at go-live.
- Get permission in writing before naming a client or their results publicly.

## Capacity
- Max active retainers: ___
- Max diagnostics per week: ___
- Hours per week available for client work: ___

## Case studies to collect
- [ ] Gauntlet unified app (Paul): hours saved, spreadsheets replaced
- [ ] Spartan app (Casey): what changed for coach hours and inventory
- [ ] Ya Boi app (Eric)
- [ ] Fit 5: food waste or ordering-time reduction
- [ ] TV display: monthly CloudFit cost eliminated

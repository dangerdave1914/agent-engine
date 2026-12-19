# Agent Engine

A single engine that runs agents for any business. Each business is a **pack** that plugs into it.

```
engine/   David's IP. Agents, approval panel flow, vault connectors, ad loop, video pipeline.
packs/    One folder per client. Knowledge, guardrails, settings, branding.
```

The engine never contains client content, and packs never contain engine code.
Client data lives in each client's own **vault** and is never stored in this repo (see `engine/vault/schema.md`).

## How a pack runs
1. The engine loads `engine/compliance/base-guardrails.md`.
2. The engine loads the pack's `guardrails.md`. Pack rules can add restrictions but can't loosen base rules.
3. Each agent in `engine/agents/` reads its settings from `pack.yaml` (on/off, approval level, channels).
4. Everything outbound goes through the panel (`engine/pipeline/approval-flow.md`).
5. Results are written to the client's vault and summarized in a monthly ops log.

## Packs
| Pack | Status | Notes |
|---|---|---|
| `david-agency` | **pilot** — the engine selling itself; free 2-hr diagnostic | David's own agent-building business |
| `david-coaching` | **pilot** — build and prove the pipeline here | Low risk, real numbers |
| `gauntlet` | **built, sandbox**: retention agent (new + dropped-off members from Mariana Tek) | Paul's gym. Member email off until he approves the templates |
| `ethan-ibc` | **built, lead-facing OFF** | Stays off until his license is reinstated |
| `mom-counseling` | design only | Strictest pack: health data, HIPAA, therapist ad ethics |
| `bar-app` | design only | Alcohol advertising and age rules |
| `_template` | copy this to start a new client | |

## Client diagnostics
New clients start in `engine/diagnostics/`: a staged questionnaire portal (Cloudflare Worker + D1) with a profile page for each client and an always-open channel for new requests. See its README.

## Build order
1. Engine: intake agent, panel approval flow, vault connector (test on `david-coaching`)
2. Email and video pipeline on `david-coaching`
3. Ad loop on `david-coaching` (small budget, real metrics)
4. Load the `ethan-ibc` knowledge and get his agency's approved-claims sign-off; go live after reinstatement
5. Other packs as their contracts are signed

## Ownership
See `IP.md`. Have counsel review it before any client contract is signed.

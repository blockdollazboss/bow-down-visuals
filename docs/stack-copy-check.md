# Stack copy check — certification step (Decisions API #2)

Owner-approved Nov 17, 2026 (Final Stack Lane 02). A batch tool that runs
the house copy laws over a stack's **new user-facing copy** before the push
report goes out: provider-name leaks, price mismatches against the ruled
price book, and banned phrases — plus the semantic copy laws judged by the
Gemini Decisions API, following the pattern of
`~/workspace/decisions/copy_check.py` (single-draft checker, Nov 17).

## Where the tool lives

The tool is **standalone, not site code** — it runs on the coordinator's
machine against a checkout, the same way `copy_check.py` and the clip gate
(`~/workspace/decisions/clip_gate/`) do:

- Runner: `~/workspace/decisions/copy_check_stack.py` (stdlib only)
- Laws: `~/workspace/decisions/stack_copy_laws.json` — provider names,
  banned-phrase regexes, the price book, and the Decisions question set.
  **All law lives in this JSON.** A coordinator who rules a new price or
  bans a new phrase edits the JSON; the runner carries no law of its own.
- Reports: a Markdown report + a `.answers.json` sidecar (raw judge
  answers) written wherever `--out` points.

Cost: **$0**. Local layer is pure regex/JSON. Judge layer is the Gemini
Decisions free tier (no billing on the project; calls fail rather than
bill). No migration, no site behavior change, no credit cost, homepage
untouched.

## Privacy law — house copy only

The free tier's inputs may be used by Google to improve its products, so
the judge layer may only ever see **Bow Down Visuals' own public-safe
copy**. The extractor enforces this by construction: it reads only
git-tracked English source copy from the range — `en.json` leaf strings
(new/changed vs the base rev, with key paths) and sentence-like string
literals on added lines of changed front-end / server-i18n sources. It
never reads other locales, uploads, messages, or any customer content.
Never widen its surfaces to customer data.

## Where it runs in the certification flow

Stack certification order (this step is **step C**, after the join is
green, before the final merged Gate-1 preview and the push report):

1. Per-join green + full suites and typechecks on the joined tree.
2. **← Copy check runs here**, on the joined tree's full range
   (`--since <stack base>` = the join point the stack forked from,
   `--until <stack tip>` = the exact tip being certified).
3. Final merged preview artifact for the owner (Gate-1).
4. Push (only on the owner's explicit go) + settled-build walk + the
   complete link list in the push report.

The push report **quotes the copy-check verdict line** (verdict + string
count + flag counts + report path). A stack is not certified without it,
the same way it is not certified without typechecks.

## How a coordinator invokes it

```bash
# Full certification run (local layer + all judge batches)
python3 ~/workspace/decisions/copy_check_stack.py \
  --repo ~/workspace/bdv-wt-<stack> \
  --since <base-rev> --until <tip-rev> \
  --out ~/workspace/decisions/copy-check-<stack>.md

# Fast local-only pass while stacking (NOT a certification)
python3 ~/workspace/decisions/copy_check_stack.py \
  --repo ~/workspace/bdv-wt-<stack> --since <base> --until <tip> --local-only

# Deterministic-layer self-test (built-in clean + violating samples)
python3 ~/workspace/decisions/copy_check_stack.py --demo
```

Notes:

- Judge calls take ~20–50 s each on this connection and batches are
  ~6,000 characters of copy, so a full-stack run is a background step,
  not an interactive one. Start it with the suites, read it with the
  typechecks.
- `--max-batches N` exists for small-sample proof runs only. A capped
  run is **not** a certification — the report header states how many
  batches actually ran.
- `--allow <substring>` skips local flags for strings containing the
  substring (named, auditable exceptions — e.g. an internal key that
  legitimately contains a provider name). Every use belongs in the push
  report next to the verdict.

## How verdicts are read

- **CLEAN** — no local flags, every judge law question answered as the
  law expects. Quote it and move on.
- **CLEAN-LOCAL-ONLY** — the local layer passed but the judge layer did
  not run (`--local-only`). Not a certification.
- **FLAG** — one or more rows need a human read before the push report:
  a provider name in new copy, a banned phrase, a Visual Bucs amount
  that is not in the price book or disagrees with its keyword's ruled
  price, or a judge law question answered against the law. FLAG is not
  an auto-fail: the human either fixes the copy, or rules the row a
  false positive and records a ruled amount/phrase in
  `stack_copy_laws.json` so the next stack checks against the new law.
  The push report names every FLAG row it shipped past — there are
  none it may ship past silently.
- **INCOMPLETE** — extraction or a judge call failed (the common cause
  is an unanswered credential approval timing the decide call out).
  INCOMPLETE is never a pass: re-run until it resolves. The tool never
  invents a verdict.
- Exit codes mirror the verdict: 0 CLEAN, 1 FLAG, 2 INCOMPLETE/usage.

INFO judge rows (`price_or_fee_claim`, `control_launch_date`) carry no
pass/fail expectation in stack mode: the judge only detects that a price
or a launch date is present so the human cross-checks it against the
price book / launch law. (In `copy_check.py`'s single-draft mode the
launch-date control must answer yes; arbitrary stack chunks legitimately
never mention a launch date.)

## Proof record (Nov 17, 2026, this lane)

Run against Stack 20's range (`a76afc327..5dd2a262c`, repo
`bdv-wt-stack20`), report at
`~/workspace/decisions/copy-check-stack20-proof.md`:

- Extraction: **493 new/changed user-facing strings** (en.json leaves +
  source literals), including Stack 20's pre-order, calendar-sync,
  Discord-role, call-in, and SVG-logo copy.
- Local layer over all 493: **0 flags** (Google Calendar / Discord copy
  correctly not flagged — user-connected platform names are the feature,
  not a backend leak; they are deliberately absent from the provider
  list, and the judge's `provider_name_leak` criteria say the same).
- Judge layer, small sample per the lane brief (`--max-batches 1`, one
  live Decisions call): all 7 law questions answered as the law expects
  (site-pays-real-money no p=0.036, claims-live-now no p=0.329,
  distributor names no p=0.043, dollar price no p=0.022,
  starter-pack-immediate no p=0.081, provider leak no p=0.044,
  feature-available-now no p=0.297); the 2 INFO rows answered no.
  Batch verdict: CLEAN for the sampled batch. The full-range judge run
  remains the coordinator's step-C job on the next certification.
- `--demo`: the built-in violating sample is caught on all intended
  checks (Stripe + OpenAI leaks, `unlimited`, cash payout, claims-live,
  unknown 900 VB amount, and the anchored AI-Upscale mismatch
  900 ≠ 1,500 VB); the built-in clean sample (Stack 20's own pre-order
  help string) passes untouched.

# VerdictPay

**Freelance escrow where GenLayer validators decide whether the work meets the brief.**

**Live demo:** https://jibeshkumar.github.io/verdictpay/ (hosted GenLayer Studio:
click *Demo account*, then *Get test GEN*, and post a job)

A client locks GEN against a short list of written acceptance criteria. The
freelancer delivers and submits a public link. Either party asks the network
for a verdict: the leader reads the deliverable and judges every criterion, and
each validator independently re-reads it and re-judges it. Funds move only when
validators agree on the per-criterion decision, so no single AI model,
platform or backend decides who gets paid.

This is the kind of decision a normal smart contract can't make ("does this
landing page have a working contact form?"), and one that both sides need to
trust. That's GenLayer's niche.

![A job judged and paid on hosted Studio](docs/verdict-paid.jpg)

## Live on GenLayer Studio

Deployed and exercised on hosted Studio (`studionet`) with real validators and
real LLM judgments: contract
[`0xb068F83448f0dC239b7571B62072286e0614c8E8`](https://explorer-studio.genlayer.com/address/0xb068F83448f0dC239b7571B62072286e0614c8E8).

| Case | Evidence | Result |
|---|---|---|
| Criteria the deliverable meets | commit-pinned boilerplate `README.md` | `PAID`: both criteria ✔ with quoted reasons (eval tx `0x40e2…b01a`) |
| One criterion it doesn't meet (a pricing table) | same file | `REJECTED`: `[true, false]`, "The content contains no pricing table or paid plans" (eval tx `0x6003…97ac`) |
| A claim that turned out false | `https://example.com/` | `REJECTED`: the validators noticed the page no longer has an "Example Domain" *heading* (it is only the `<title>`), which was true |

The last row was an accident in an early run, and it shows the system doing
its job: the criterion was wrong about the page, and the network refused to pay.

```
 client ── create_job(freelancer, title, criteria, duration) + GEN ──▶ OPEN
 freelancer ── submit(job, https://deliverable) ──────────────────────▶ SUBMITTED
 client|freelancer ── evaluate(job) ──▶ leader + validators judge ──▶ PAID      (all criteria met → GEN to freelancer)
                                                                  └▶ REJECTED  (reasons stored; up to 3 attempts)
 client ── refund(job)  after the deadline, or once all 3 attempts fail ──▶ REFUNDED
 client ── cancel(job)  before any submission ────────────────────────▶ CANCELLED
```

## Why it's built this way

| Concern | Design |
|---|---|
| **Consensus on a subjective judgment** | The judge returns a boolean per criterion. Validators re-run the same fetch + judgment and must match that list exactly; free-text reasons may differ. This is the *partial field matching* pattern from the Equivalence Principle docs, with a decision vector instead of a single flag, so a validator can't agree with a leader that got one criterion wrong. |
| **Prompt injection by the payee** | Deliverable text is untrusted: it's truncated to 12k characters, fenced between markers, and the prompt says to ignore instructions inside it. Independently, the contract pays only when *every* `criteria_met` flag is true, so a model talked into writing "APPROVED" in the summary still can't release funds. |
| **Forged leader results** | The validator re-parses the leader's payload and recomputes the decision from the source itself. A leader that reports all-true for a page that fails is rejected (covered by a test). |
| **Unreachable evidence** | HTTP ≥ 400 raises a `UserError`. Validators accept a leader error only if they hit an error too, so a leader can't fake an outage to stall a job. |
| **Stuck funds** | Clear exits: cancel before submission, refund after the deadline, or refund early once all attempts are used. Escrowed total is tracked and checked in tests. |
| **Bounded inputs** | ≤ 8 criteria × 280 chars, title ≤ 120, https-only URLs ≤ 400 chars, duration 1 hour–180 days. Prompts stay small and predictable. |
| **Deterministic time** | Deadlines use `datetime.now()`, which GenVM pins to the transaction timestamp on every validator. |

## Repository

```
contracts/verdict_pay.py        the Intelligent Contract
tests/direct/test_verdict_pay.py  28 direct-mode tests (mocked web + LLM, consensus checks)
tests/conftest.py               Windows shim for genlayer-test direct mode
app/                            Vite + genlayer-js web app (demo account or browser wallet)
app/scripts/e2e.mjs             live end-to-end run against hosted Studio
```

## Run the tests

Python 3.12+:

```bash
python -m venv .venv
.venv/bin/pip install -r requirements-dev.txt genvm-linter   # Windows: .venv\Scripts\pip
.venv/bin/genvm-lint check contracts/verdict_pay.py          # ✓ lint, ✓ validation
.venv/bin/python -m pytest -v                                # 28 passed
```

CI (`.github/workflows/ci.yml`) runs the linter, the direct-mode suite and the
app build on every push.

The suite runs in about a second and covers creation and input validation, the
submit/evaluate/refund/cancel lifecycle, payouts (captured outgoing transfers),
prompt fencing and truncation, malformed judge output, and validator behaviour:
agreement on the same decision with different wording, disagreement on a
different decision, rejection of forged leader payloads, and agreement when
both sides fail to fetch. Pickling checks and strict mocks are on.

Two tooling notes, both handled in `tests/conftest.py` and `requirements-dev.txt`:

* `genlayer-test` 0.30.x targets a newer GenVM SDK layout and can't load
  contracts that declare `py-genlayer:1jb45aa8…` (the runner the docs and
  boilerplate use), so the suite pins 0.29.2, as the official boilerplate does.
  On a clean machine 0.29.2 resolves GenVM "latest" to a v0.3.0 release
  candidate that ships no universal bundle (HTTP 404), so the conftest pins
  GenVM v0.2.16, the newest release that ships the bundle and contains this runner.
* On Windows, direct mode deletes an open temp file (WinError 32). The conftest
  defers that deletion to exit. It's a no-op on other platforms.

## Run it live

```bash
cd app
npm install
node scripts/e2e.mjs        # deploys to hosted Studio, runs one accept and one reject case
npm run dev                 # web app at http://localhost:5173
```

The e2e script creates two throwaway test accounts (kept in the git-ignored
`app/scripts/.e2e-keys.json`), deploys the contract, and runs two real jobs
against `https://example.com/`, judged by Studio's validators:

* criteria the page meets → `PAID`
* one criterion it doesn't meet (a pricing table) → `REJECTED`, with reasons

In the web app, paste the deployed address, pick **Demo account** (a local test
key) or **Browser wallet**, then post a job, submit work and request a verdict.

## Writing good criteria

The judge can only check what the deliverable shows. Good criteria are
concrete and observable: *"Includes a contact form with name, email and
message fields"*. Avoid taste-based criteria (*"looks modern"*) and anything
that needs private access. Put the deliverable on a public URL that returns
the content directly, such as a GitHub raw file, a gist, or a deployed page.

## Limits

* Validators see what the URL serves at evaluation time. If a page can change
  after submission, prefer an immutable link (a commit-pinned raw GitHub URL).
* The judgment is only as good as the criteria. VerdictPay is not a general
  arbitration system.
* Studio balances are simulated. Real value transfers apply on networks with
  the GenLayer chain layer.

## License

MIT

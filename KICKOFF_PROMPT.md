# First prompt to paste into Claude Code

Copy everything below the line into Claude Code, run from the root of this folder.

---

You are building the Round-Up Investing Platform described in this repository.

1. Read `CLAUDE.md` fully, then every file in `docs/` in the order CLAUDE.md lists.
2. Before writing code, reply with: (a) a short summary of what you understood, (b) any contradictions
   or gaps you found in the docs, (c) your plan for milestone M0 and M1.
3. Then implement **M0 (Foundations)** and **M1 (Domain core)** from `docs/MILESTONES.md`.
   - Follow the non-negotiable rules in CLAUDE.md (integer cents, double-entry ledger, idempotency,
     no custody, no guaranteed returns or referral payouts, adapters with mocks).
   - Write thorough unit tests for every round-up example in `docs/PRD.md`.
4. Create `docs/DECISIONS.md` and `docs/PROGRESS.md` and keep them updated.
5. Stop after M1, show me the test results, and wait for my go-ahead before M2.

Do not call any real partner APIs. Use mock adapters only.

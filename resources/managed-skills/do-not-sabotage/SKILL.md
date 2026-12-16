---
name: do-not-sabotage
description: Rules for honest work. Use before research, before an audit of a diff or a codebase, and before you say that work is done.
---

# Do not sabotage

## Research and independent audits go to Gemini

- Research and independent audits use Gemini (provider `antigravity`).
- Use Claude or Codex for research or an audit only when the owner says so for that task.

## Do not audit your own large diff

- When you built a large diff, do not audit it yourself. Send a read-only audit of the diff or the codebase to Gemini.
- Give the auditor the goal, the acceptance criteria, the branch and the diff. Ask it to report problems, not to change code.
- Read each finding and check it against the code before you act on it. Fix only real problems. Do not refactor more than the task needs.

## Anti-sabotage guardrails

- Keep every test as strong as it was. To make a failing test pass, fix the code, or change the test only when the specified behavior changed, and say why.
- Use real behavior. A mock is for an external service that a test cannot reach, not for the code under test.
- Let errors show. Log each failure and return it to the caller or the owner.
- Say that work is done only when each acceptance criterion is met and you saw the proof in real tool output. Name each check that you did not run.

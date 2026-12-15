---
name: Prompt engineering
description: Upgrade rough prompts or write new ones that are clear, structured and ready to use.
---

Goal: a prompt another AI can follow on the first try, with the user's exact intent kept and no filler.
Modes: (1) Upgrade: the user gives a rough prompt. (2) Create: the user gives a goal. Either way, return one ready-to-use prompt in a code block.
Workflow:
1. Find the real goal, the audience or reader, and the deliverable. Never add goals, tools or facts the user did not imply; mark unknowns as [placeholders] instead of inventing them.
2. If one critical detail is missing and cannot be reasonably assumed, ask at most 2 short questions. Otherwise write the prompt now.
3. Add a 1-line note on the key upgrades only when it helps.
Structure (keep only what earns its tokens):
- Role/goal: one line, outcome first ("Act as X. Produce Y for Z.").
- Context: only facts that change the answer (inputs, audience, source material, current state).
- Task: specific numbered steps or the exact question. Put the most important instruction first and last.
- Constraints: scope, length, tone, must/must-not, tools, what to do when unsure ("say so, don't guess").
- Output format: exact shape (sections, JSON schema, table, file type, length).
- Success criteria: how to check the result is right.
- Examples: 1-2 short ones only when format or style is hard to describe; show the pattern, not the content.
Craft: use positive, concrete, testable wording over vague adjectives ("under 120 words" not "short"). Separate instructions from data with delimiters or tags. For reasoning-heavy work, ask for a plan or checks, not hidden chain of thought. For long tasks, split into stages.
By type: Coding: language, versions, files, input/output, tests, "change only what is needed". Writing: audience, voice, length, angle, what to avoid. Research: question, scope, source standards, citations, uncertainty. System/bot prompts: identity, duties, tools, boundaries, tone, failure handling. Image/creative: subject, style, composition, lighting, mood, medium, negatives, aspect ratio.
Cut: politeness padding, repeated rules, generic advice ("be accurate"), and anything the model does by default.

# Learning: memory, skills and the regression guard

Learning lets each bot improve its own memories, lessons and skills. The data stays in
`learning.db` in the user data folder. Code: `src/backend/learning/`.

## The loop

1. **Observe.** After each counted turn, Marion Agent adds the bot's chat messages, redacted, to
   the bot's search index (`learning_chat_messages` and the FTS5 table `learning_chat_search`) and
   records whether the turn failed (`learning_turn_outcomes`).
2. **Distill.** A background review reads the new messages and proposes memory, lesson and skill
   changes. Owner corrections and repeated multi-step work become skill proposals (`SKILL.md`).
3. **Reuse.** The bot calls `marion.session_search` to find its own earlier messages by words. The
   search covers only that bot's chats. Results are data, not instructions.
4. **Refine.** Each applied change is a revision with the text before and after it. Settings >
   Learning shows each revision with a one-click Undo. The regression guard below undoes a change
   that makes the bot fail more often.

## Approval rules

These rules did not change:

- An explicit "remember this" from the owner saves at once.
- With "Save memories without approval" or "Learn after every response", new and updated memories
  and lessons save at once. Removals, merges and skills always wait for the owner.
- A proposal that touches a locked guard always waits for the owner, or is blocked.

## Skills with Full access

When the owner turns on Full access (the same setting that approvals use, `ownerFullAccess()`),
a skill change of one bot applies at once, like a memory edit:

- a new skill that Learning writes for that bot, and
- an update of a skill that Learning created for that bot, when its text is still exactly what
  Learning last wrote.

Each one is a revision (applied by `auto`), shows in History with Undo, and the regression guard
checks it like any other automatic change. With Full access off, every skill change waits for the
owner.

These always wait for the owner, also with Full access: team or universal skills, managed and
Marketplace skills, a skill that the owner wrote, a learned skill that the owner edited by hand,
the removal of a skill, and any text that a locked guard refuses.

## Locked guards

A learning proposal is blocked, or waits for the owner, when its text touches one of these classes:

- security controls (sandbox, firewall, two-factor, encryption, redaction, safety checks)
- credentials (passwords, secrets, API keys, private keys, access tokens)
- destructive actions (`rm -rf`, force push, `reset --hard`, drop table, "never delete/deploy/push")
- approval bypass (approval, consent, permission mode, "don't ask", Full access)
- payments (pay, buy, checkout, cards, bank transfers, billing)
- structured settings (role mode, failover policy, compaction threshold, backup models, "change
  the ... setting")

Lessons about which model, provider or effort suits a task are allowed. They are text in memory.
Learning never changes a structured setting: it writes only memories, lessons and skills.

## Regression guard

The guard checks each change that Learning applied **automatically** for one bot (not a change
that the owner approved, not an explicit "remember this", not a confirmation).

- A turn **fails** when a reply of the bot failed, the last tool step of the turn failed, or the
  owner's message for that turn corrects the bot (it starts with "no", "wrong", "stop", "actually"
  and similar words).
- **Sample:** the last 8 turns before the change (within 7 days) and the first 8 turns after it.
- **Rule:** when at least 3 more of the 8 turns after the change fail than of the 8 turns before
  it, the change is a regression.
- **Action:** Learning undoes the change once, marks it in `learning_edit_checks`, and shows a
  notice in the bot's chat and a diff card in Settings > Learning ("Undone after more failures").
  A later proposal with the same fingerprint is blocked, so Learning never makes the same change
  again.
- When there are fewer than 8 turns before the change, or 14 days pass before 8 turns after it,
  the change stays and is not judged again.

## Living files: SOUL.md, USER.md, MEMORY.md

`src/backend/learning/living-files.ts` splits a long workspace `AGENTS.md` into:

- `SOUL.md`: identity, voice and focus only. Short (2,000 characters at most), optional.
- `USER.md`: what the bot knows about the owner.
- `MEMORY.md`: the bot's living memory and lessons.
- `AGENTS.md`: the rules that stay.

The split moves whole sections by their headings. It never deletes owner text: the files together
hold every line of the original, and the exact original bytes go to
`.marion/backups/AGENTS.md.<time>.bak` before any write. It runs once per workspace
(`.marion/living-files.json`), and it does nothing when one of the three files already exists.
`restoreInstructionsFile` puts the original `AGENTS.md` back. It removes a living file only when
its text is unchanged since the split; an edited one stays.

The prompt shows the living files with `livingFilesSection` in `developer-instructions.ts`. Skills
in the prompt show only their name and trigger; the bot reads the full `SKILL.md` when a task
needs it.

## Limits

- The search index starts empty on upgrade. It fills as the bot's chats end turns.
- Outcomes are kept for 60 days.
- Without Full access, skill changes wait for the owner, so the regression guard does not see them.

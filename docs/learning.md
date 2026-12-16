# Learning: memory, skills and the regression guard

Learning lets each bot improve its own memories, lessons and skills. The data stays in
`learning.db` in the user data folder. Code: `src/backend/learning/`.

## The loop

1. **Observe.** After each counted turn, Marion Agent adds the bot's chat messages, redacted, to
   the bot's search index (`learning_chat_messages` and the FTS5 table `learning_chat_search`) and
   records whether the turn failed (`learning_turn_outcomes`).
2. **Distill.** A background review reads the new messages after each response (and once when the
   bot is idle) and writes memory, lesson and skill changes. Owner corrections and repeated
   multi-step work become skills (`SKILL.md`). Each change applies at once or is dropped.
3. **Reuse.** The bot calls `marion.session_search` to find its own earlier messages by words. The
   search covers only that bot's chats. Results are data, not instructions.
4. **Refine.** Each applied change is a revision with the text before and after it. Settings >
   Learning shows each revision with a one-click Undo, and each dropped change with its reason. The regression guard below undoes a change
   that makes the bot fail more often.

## No questions

Learning asks nothing. There is no list of waiting changes, no approval and no badge. The checks in
`learning-rules.ts` decide for each change:

| Check | Result |
| --- | --- |
| The text touches a locked guard, or the item is locked | dropped, `locked_rule` |
| The owner wrote the item, and the change is not a correction by the owner | dropped, `owner_item` |
| The item is gone | dropped, `unknown_target` |
| The regression guard undid the same change before | dropped, `regressed` |
| The list is full | dropped, `full` |
| The text is the same as a known fact | no new item; the known one counts one more source |
| All other changes | applied, as a revision with Undo |

A dropped change is a row with `status = 'blocked'` and a `refusal`. Settings > Learning > History
shows it as "Not saved" with the reason.

`LearningService.submit` stores each change as `pending` first and then decides it, so a stop in the
middle loses nothing. `settlePending` runs at each start and after each review. It decides the rows
that are still `pending`: a skill that found no free background slot, and the changes that waited
for an approval in version 0.82.0 and older. A row older than 30 days is dropped with `expired`.

"Learn after every response" and "Weekly cleanup" are on by default. A preference file of an older
version has no `automatic` field: the first load turns both switches on and writes the field once.
A later choice of the owner stays (`learning-preference-store.ts`).

## Skills

Learning saves a new skill for the bot that learned it. It updates or removes a skill only when
Learning created it for that bot and its text is still exactly what Learning last wrote. A skill
that the owner wrote or edited, and a managed or Marketplace skill, is an `owner_item`. The text of
the written skill passes the locked guards again before it is saved.

The server setting "Skill learning" can turn skills off. Its "Ask first" choice is for an owner who
wants a question in the chat for each skill. It is not the default.

## Locked guards

A learned change is dropped, also after an explicit "remember this", when its text touches one of
these classes:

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

The guard checks each change that Learning applied by itself (not an explicit "remember this", not a
confirmation). A change for one bot uses the turns of that bot. A change for the whole team uses the
turns of all bots.

- A turn **fails** when a reply of the bot failed, the last tool step of the turn failed, or the
  owner's message for that turn corrects the bot (it starts with "no", "wrong", "stop", "actually"
  and similar words).
- **Sample:** the last 8 turns before the change (within 7 days) and the first 8 turns after it.
- **Rule:** when at least 3 more of the 8 turns after the change fail than of the 8 turns before
  it, the change is a regression.
- **Action:** Learning undoes the change once, marks it in `learning_edit_checks`, and shows a
  notice in the bot's chat and a diff card in Settings > Learning ("Undone after more failures").
  A later change with the same fingerprint is dropped, so Learning never makes the same change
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
(`.marion/living-files.json`), and it does nothing when one of the three files already has text of
the owner. A heading is a Markdown heading, a short line that ends with a colon, or a line in capital
letters, with an empty line before it and text after it. When a file is not split, the log has one
line, and Settings > Learning names the bot and the reason. A changed `AGENTS.md` is tried again.
`restoreInstructionsFile` puts the original `AGENTS.md` back. It removes a living file only when
its text is unchanged since the split; an edited one stays.

### What Learning writes in USER.md and MEMORY.md

SQLite is the source of learned items. After each apply, undo, rollback or edit,
`learned-files.ts` writes the items between two markers:

```
<!-- marion:learned:start -->
...
<!-- marion:learned:end -->
```

`USER.md` gets the facts about the owner (6,000 characters at most), `MEMORY.md` gets the other
memories and lessons (12,000 at most), newest first. Text outside the markers belongs to the owner
and stays byte for byte. The write uses the lock of the living files, keeps a backup in
`.marion/backups` when the owner's text is new, and replaces the file in one step. A file with a
damaged marker, or a symbolic link, is left as it is and the log says so. A file that had only the
generated block is deleted when the block is empty.

The prompt gets learned items from SQLite. `readLivingFile` removes the generated block, so an item
is in the prompt one time. Bots are told that Marion Agent writes these files; a Reporter has no
file tools and does not edit them.

The prompt shows the living files with `livingFilesSection` in `developer-instructions.ts`. Skills
in the prompt show only their name and trigger; the bot reads the full `SKILL.md` when a task
needs it.

## Limits

- The search index starts empty on upgrade. It fills as the bot's chats end turns.
- Outcomes are kept for 60 days.

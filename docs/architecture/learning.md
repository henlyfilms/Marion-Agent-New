# Learning

Learning turns the memory review and skill learning into changes that apply by themselves, with a
history and an undo. Nothing waits for the owner: the checks decide to apply or to drop. The rules
are in `src/backend/learning/learning-rules.ts`, the store in `learning-store.ts`, the decisions in
`learning-service.ts` and the adapters to memories, team memories and skills in
`learning-targets.ts`. Settings > Learning shows the history. The behavior for the owner is in
[Learning: memory, skills and the regression guard](../learning.md).

## Data

Proposals and their undo history are user data, so they live in SQLite, in their own file
`learning.db` in the user data folder (`src/backend/learning/learning-database.ts`), not in a JSON
file. SQLite gives one transaction for a proposal and its revisions, CHECK rules, and a cascade
when a proposal goes away. The file is not part of `marion.db` because the released migration tests
pin the newest `marion.db` version at 71 and must not change in this phase. `PRAGMA user_version`
holds the learning schema version (3). Version 3 adds `refusal`, the reason of a dropped change. An older build refuses a newer file and changes nothing.

| Table | Contents |
| --- | --- |
| `learning_proposals` | One proposal: scope (`universal` or `agent:<id>`), target (`memory`, `skill`, `lesson`), operation (`add`, `update`, `merge`, `retire`, `confirm`, `promote`), target id, text (600 characters at most), reason (200 at most), evidence, signal, durability, confidence (0 to 100), fingerprint, status, refusal, times. |
| `learning_revisions` | One applied change: the entity kind (`agent-memory`, `universal-memory`, `skill`) and id, the JSON before and after, and when it was applied and rolled back. A revision goes away with its proposal. |
| `learning_provenance` | For each learned item: the source proposal, durability, last confirmation, how many sources confirmed it, and when it expires. |

`evidence_json` holds only references: `{ "refs": [{ agentId, threadId, messageId }], "items": [ids] }`.
It never holds chat text or logs. The released memory tables do not change.

A lesson is a memory whose text starts with `Lesson: `. It is in the agent's memories (or the team
memories), so the agent reads it with no new prompt path. A skill proposal stores the skill name on
the first line of its text and the lesson on the next lines.

## Pipeline

- The memory review and the skill review no longer write memories or skills when Learning is on for
  the agent. Their operations become drafts (`add` and `update` stay, `forget` becomes `retire`) and
  go through `LearningService.submit`.
- `submit` redacts the text and the reason with the MCP secret redaction, then calls
  `judgeProposal`:
  - a fact that the scope already has (same fingerprint, or trigram similarity 0.8 or more) becomes
    a `confirm`. A confirm changes no text, so it applies at once and moves the expiry;
  - a change with the fingerprint of another change in the same review is skipped;
  - a locked item (a locked team memory, or text that `isLockedRule` matches: approvals,
    permission mode, secrets, payments, security), an item that the owner wrote (except for a
    correction), an unknown target and a change that the regression guard undid are dropped;
  - an add to a full list is dropped (60 memories for each agent, 50 team memories, 60 skills for
    each agent, 30 lessons).
- Each change that passes applies at once and writes one revision for each changed entity. A dropped
  change keeps its `refusal`, and the overview lists the newest ones.
- `settlePending` decides rows that are still `pending` at the start and after each review: a change
  that a stop interrupted, a skill that found no free background slot, and the changes that waited
  for an approval in an older version.
- Undo restores the JSON before, for one revision or for all revisions of a batch, newest first.
- The agent `remember` and `forget_memory` tools stay immediate when the owner's message of that
  turn asks for it ("remember", "keep in mind", "note that", "forget"). Otherwise they go through
  the same checks as a review. The commit of an immediate `remember` is recorded as an applied `explicit` proposal.
- `propose_learning` lets an agent give a memory or a lesson to Learning. The checks decide, and the
  tool answers with the result.
- After each change `learned-files.ts` writes the learned items to `USER.md` and `MEMORY.md`.

## Triggers and budget

| Rule | Value |
| --- | --- |
| Idle before a review | 10 minutes |
| Owner messages since the last review | 3 or more |
| Review cooldown for each agent | 30 minutes |
| Cooldown after a failed review | 30 minutes |
| Reviews each day, for the whole app | 24 |
| Chat text sent to a review | 12,000 characters, newest messages first |
| Proposals from one review | 4 |
| Model | One side call on the agent's own provider, at its lowest effort |

With "Learn after every response" (on by default) a review starts after each turn and keeps only the
failure cooldown and the busy check. `shouldReview` also waits while the agent is busy. A correction ("no,", "don't", "stop", "wrong", "actually", ...), a verified outcome (the owner
accepts after work steps that all passed) and a repeated failure (the same failure fingerprint
twice in 7 days, from `classifyFailure`) start a review at the end of the turn, with the same
cooldowns. "Learn from this chat" (Settings > Learning > Agents) starts a review now; it keeps only
the busy check and the daily limit. There is no new background loop: the idle timer of the memory
review runs the reviews and the weekly cleanup.

## Weekly cleanup

On by default. The idle timer runs it once in 7 days. It makes:

- a merge of facts that one scope keeps twice;
- a promotion of a fact that two or more agents keep to a team memory (the agent copies go away);
- a `retire` of an item that was not confirmed in time: 30 days for `semi`, 48 hours for
  `ephemeral`.

It never merges, shares or removes an item that the owner wrote.

## Settings

`marion-learning-v1.json` in the user data folder keeps the switch, "Learn after every response"
and the weekly cleanup (all on by default), the agents with Learning off, and the time of the last cleanup. The
field `automatic` marks a file that was moved to these defaults once.

## Limits

- Learning works only on this Mac.
- The failure history for the repeated-failure trigger and the review counters are in memory, so a
  restart clears them.
- Undo of a team memory or an agent memory that was removed puts it back with a new id.

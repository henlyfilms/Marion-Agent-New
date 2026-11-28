# Marion Agent export import

Settings > Import reads a bots export (`.md`) of the old Marion Agent app and adds its content to
the existing stores. The code is in `src/main/marion-import/`.

## Flow

1. The main process opens the file dialog (`.md` only). The renderer never sends a path. The
   service refuses a file over 5 MB.
2. `bots-export-parser.ts` reads the Markdown into a typed export. It handles four-backtick blocks
   that contain a fenced block, `_null_` cells, numbered timestamp cells and `_none_` integrations.
   It refuses a repeated id, a block with no end and a heading that differs from the name.
3. `import-plan.ts` is a pure function. It makes a plan of `create`, `update` and `skip` steps from
   the export, the ledger, the local ids and the chosen changes. The service writes the plan as a
   dry-run report to `userData/import-reports/` before anything changes.
4. `import-apply.ts` runs the plan through `MarionImportTargets`, one agent at a time: model
   defaults, the universal memory and skills, then each agent with its instructions, memories,
   skills and routines. At the first failure it stops and reports what it did.

## Ledger

`userData/marion-import-ledger-v1.json` maps a key `marion-agent-export:<kind>:<source id>` to the
local id, a SHA-256 hash of the imported content and the import time.

- No entry: create. The same hash: skip. Another hash: update in place.
- An entry whose local item is gone: skip with a note. The import does not bring back what the owner
  removed.
- A multi-step create (agent, skill, universal memory) writes the entry with an empty hash right
  after the first step. A retry after a failure then updates that item and does not make a second
  one.

## Mapping

| Export | Marion Agent |
| --- | --- |
| name, description, job | agent name, description, label (title) |
| full instructions | `AGENTS.md` in the agent workspace |
| color, shape, glow, stem color | avatar fields; named colors map to the palette, an unknown shape gets the default berry |
| chat provider, model, chat effort | provider (`gemini` to `antigravity`), model and effort as stored; no provider follows the defaults |
| role `executive` or primary | executive |
| pinned | sidebar pin, on create only |
| memory | agent memory; the store keeps no source or date, so the report keeps them. A memory longer than the store limit becomes parts, split at sentence ends (else at words), each ending with " (part n/m)", with the keys `memory:<source id>#<n>` |
| skill | local skill library entry, installed on the agent; a name that more agents use gets the agent name |
| routine | routine with a custom cron schedule and the time zone |
| universal memory, universal skill | universal memory (locked), universal skill |
| global defaults | model defaults; a provider with no default keeps the app default |

Runtime fields (generation, sequence numbers, unread, context tokens, completion and reflection
times, last run, model label) are not imported. Integrations become a note; nothing is connected.

## Proposed changes

The preview shows these as one checklist, all on. The owner can turn each off.

- Medium effort: an agent with its own provider and an effort above Medium gets Medium.
- Short names: a name with more than one word keeps its first word.
- Label from the name: an empty label gets the text in parentheses of the name.
- Past one-time routines: a cron with a fixed day and month that already ran, or a prompt that says
  to run only on a date, is imported off.
- Old app paths: a routine whose prompt reads `server.log`, `marion-agent.db` or the old app folder
  is imported off. It always gets a note.

The plan also marks exact and near-duplicate memories of each agent in the report. The Learning
queue (Phase 9) will take them.

## Local only

The import reads a file that the owner chooses on this Mac, so it has no Team API route and no
remote branch. The owner runs it on the Mac that holds the agents.

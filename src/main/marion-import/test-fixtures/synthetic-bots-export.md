# Marion Agent — Bots Export

- **Exported at:** 2030-01-02T03:04:05Z
- **Source DB:** `~/example/source.db` (synthetic test data)
- **Secrets policy:** no secrets in this synthetic file.

## Counts

| Item | Count |
|---|---|
| Active bots | 2 |
| Archived/deleted bots (contents omitted) | 1 |
| Universal memories | 1 |
| Universal skills | 1 |
| Per-bot memories (active bots) | 5 |
| Per-bot skills (active bots) | 3 |
| Per-bot routines (active bots) | 3 |

## Global / App Bot Defaults

- **Default chat provider** (`chat_provider_preferences`): `gemini`
- **codex default model & effort** (`subscription_model_preferences`): model `test-codex-model`, effort `medium`
- **gemini default model & effort** (`subscription_model_preferences`): model `test-gemini-model`, effort `low`
- **claude default model & effort** (`subscription_model_preferences`): _not set (built-in default; Medium effort)_
- **Default chat model** (for inherited bots on `gemini`): `test-gemini-model`

## Universal Memories (1)

### Universal memory 1

- id: `umem_testOnly0001` · created: 2030-01-01T00:00:00.000000Z · updated: 2030-01-01T00:00:00.000000Z

```text
Sample rule: always start the sample tool in sample mode.
```

## Universal Skills (1)

### Sample universal skill

- id: `usk_testOnly0001` · created: 2030-01-01T00:00:00.000000Z · updated: 2030-01-01T01:00:00.000000Z
- **description:**

```text
A sample skill that all agents share.
```

- **body:**

```text
1. Read the sample.
2. Answer in one line.
```

## Active Bots (2)

### Pip Sparrow (Test Lab)

**Description:**

```text
A sample agent that tests the importer.
```

#### Identity & Role

| Field | Value |
|---|---|
| id | `bot_testAlpha001` |
| name | `Pip Sparrow (Test Lab)` |
| job (label) | `` |
| role | _null_ |
| is_primary (executive/primary) | `0` |
| kind | `agent` |
| mode | `personal` |
| template_id | `bot-builder` |
| parent_bot_id | _null_ |
| members | _null_ |
| user_id | `usr_testOwner01` |

#### Appearance & UI

| Field | Value |
|---|---|
| color | `violet` |
| shape | `wineberry` |
| glow | `1` |
| stem_color | `#69864a` |
| avatar_image | _null_ |
| work_fx | `auto` |
| pinned (starred) | `1` |
| hidden | `0` |
| sort_position | `2` |
| voice | `luna` |
| voice_speed | `1.0` |
| voice_language | `auto` |

#### Model & Reasoning (stored)

| Field | Value |
|---|---|
| chat_provider | `gemini` |
| model | `test-gemini-model` |
| chat_model_label | `Test Gemini` |
| chat_effort | `high` |
| effort | `medium` |
| context_tokens | `1200` |
| compact_at_tokens | _null_ |

#### Access, Desktop & Orchestration

| Field | Value |
|---|---|
| full_access | `0` |
| app_access | `[]` |
| orchestration | _null_ |
| desktop_always_on | `0` |
| desktop_idle_minutes | _null_ |

#### State & Timestamps

| Field | Value |
|---|---|
| generation | `1` |
| next_seq | `5` |
| rev | `9` |
| unread | `0` |
| created_at | `1893456000000` (2030-01-01T00:00:00.000000Z) |
| updated_at | `1893459600000` (2030-01-01T01:00:00.000000Z) |
| completed_at | _null_ |
| last_reflected_at | _null_ |
| deleted_at | _null_ |

#### Effective Chat Settings (resolved)

- provider: `gemini` · model: `test-gemini-model` · **effective chat_effort: `high`** · chat_effort_source: `bot_override` (override)

#### Full Instructions

```text
You are Pip. Test the sample importer.

Rules:
- Keep replies short.
```

#### Integrations

_none_

#### Per-Bot Memories (3)

**Memory 1** — id `mem_testAlpha001` · source `chat` · created 2030-01-01T00:00:00.000000Z

```text
User wants short replies.
```

**Memory 2** — id `mem_testAlpha002` · source `learned` · created 2030-01-01T00:10:00.000000Z

```text
User wants short replies.
```

**Memory 3** — id `mem_testAlpha003` · source `learned` · created 2030-01-01T00:20:00.000000Z

```text
The user wants short replies!
```

#### Per-Bot Skills (2)

##### Skill: Lessons learned

- id: `skl_testAlpha001` · created: 2030-01-01T00:00:00.000000Z · updated: 2030-01-01T02:00:00.000000Z
- **description:**

```text
What this sample agent learned.
```

- **body:**

````text
- Put code in a fenced block:
```sql
SELECT 1;
```
- Keep it short.
````

##### Skill: Sample triage

- id: `skl_testAlpha002` · created: 2030-01-01T00:00:00.000000Z · updated: 2030-01-01T00:00:00.000000Z
- **description:**

```text
Sort sample ideas.
```

- **body:**

```text
1. List the ideas.
2. Pick one.
```

#### Per-Bot Routines & Check-ins (2)

##### Routine: One-time sample wake-up

| Field | Value |
|---|---|
| id | `rt_testAlpha001` |
| schedule | `5 9 3 1 *` |
| timezone | `America/Los_Angeles` |
| enabled | `1` |
| trigger_id | _null_ |
| trigger_config | _null_ |
| last_run_at | `1893690300000` (2030-01-03T17:05:00.000000Z) |
| created_at | `1893456000000` (2030-01-01T00:00:00.000000Z) |

**prompt:**

```text
Run only on January 3, 2030. Say hello to the sample team.
```

##### Routine: Sample log watch

| Field | Value |
|---|---|
| id | `rt_testAlpha002` |
| schedule | `0 */4 * * *` |
| timezone | `America/Los_Angeles` |
| enabled | `1` |
| trigger_id | _null_ |
| trigger_config | _null_ |
| last_run_at | _null_ |
| created_at | `1893456000000` (2030-01-01T00:00:00.000000Z) |

**prompt:**

```text
Read the last lines of server.log and report new errors.
```

### Quokka

**Description:**

```text
A second sample agent.
```

#### Identity & Role

| Field | Value |
|---|---|
| id | `bot_testBravo001` |
| name | `Quokka` |
| job (label) | `Sample Lead` |
| role | `executive` |
| is_primary (executive/primary) | `1` |
| kind | `agent` |
| mode | `teammate` |
| template_id | _null_ |
| parent_bot_id | _null_ |
| members | _null_ |
| user_id | `usr_testOwner01` |

#### Appearance & UI

| Field | Value |
|---|---|
| color | `#00aa33` |
| shape | `octopus` |
| glow | `0` |
| stem_color | _null_ |
| avatar_image | _null_ |
| work_fx | `ripple` |
| pinned (starred) | `0` |
| hidden | `0` |
| sort_position | _null_ |
| voice | _null_ |
| voice_speed | _null_ |
| voice_language | _null_ |

#### Model & Reasoning (stored)

| Field | Value |
|---|---|
| chat_provider | _null_ |
| model | _null_ |
| chat_model_label | _null_ |
| chat_effort | _null_ |
| effort | `medium` |
| context_tokens | _null_ |
| compact_at_tokens | _null_ |

#### Access, Desktop & Orchestration

| Field | Value |
|---|---|
| full_access | `0` |
| app_access | `["sample"]` |
| orchestration | _null_ |
| desktop_always_on | `0` |
| desktop_idle_minutes | _null_ |

#### State & Timestamps

| Field | Value |
|---|---|
| generation | `2` |
| next_seq | `1` |
| rev | `3` |
| unread | `1` |
| created_at | `1893456000000` (2030-01-01T00:00:00.000000Z) |
| updated_at | `1893456000000` (2030-01-01T00:00:00.000000Z) |
| completed_at | _null_ |
| last_reflected_at | _null_ |
| deleted_at | _null_ |

#### Effective Chat Settings (resolved)

- provider: `gemini` · model: `test-gemini-model` · **effective chat_effort: `low`** · chat_effort_source: `provider_default` (inherited)

#### Full Instructions

```text
You are Quokka. Lead the sample team.
```

#### Integrations

`gmail`

#### Per-Bot Memories (2)

**Memory 1** — id `mem_testBravo001` · source `chat` · created 2030-01-01T00:00:00.000000Z

```text
The sample team meets on Mondays.
```

**Memory 2** — id `mem_testBravo002` · source `learned` · created 2030-01-01T00:05:00.000000Z

```text
Sample reports go to the shared folder.
```

#### Per-Bot Skills (1)

##### Skill: Lessons learned

- id: `skl_testBravo001` · created: 2030-01-01T00:00:00.000000Z · updated: 2030-01-01T00:00:00.000000Z
- **description:**

```text
What this sample agent learned.
```

- **body:**

```text
- Ask before a big change.
```

#### Per-Bot Routines & Check-ins (1)

##### Routine: Weekly sample summary

| Field | Value |
|---|---|
| id | `rt_testBravo001` |
| schedule | `30 8 * * 1` |
| timezone | _null_ |
| enabled | `0` |
| trigger_id | _null_ |
| trigger_config | _null_ |
| last_run_at | _null_ |
| created_at | _null_ |

**prompt:**

```text
Write a short weekly summary of the sample work.
```

## Check-ins (app-level proactivity)

_No proactivity/check-in settings stored (table empty)._

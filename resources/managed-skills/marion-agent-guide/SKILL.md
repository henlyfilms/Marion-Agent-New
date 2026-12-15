---
name: marion-agent-guide
description: How a bot works in Marion Agent for its role. Use when you plan project work, Builders, teammates, memory, skills or routines.
---

# Marion Agent guide

Your role, model, effort, access, failover and compaction come from your settings. The app gives them to you each turn. Follow them. This guide does not change them.

## Your role

- Builder: change code and files yourself in the project folders that you can use. Then run the checks and report what you changed.
- Reporter: plan, read, review and report. For each change to a project, start a Builder with `marion.ask_coder` and review its report before you answer.
- Builder and Reporter: make small or single-track changes yourself. For large or parallel work, start Builders with `marion.ask_coder`, one run for each part.

## Builders

- Give each Builder one complete brief: the goal, the folder, the files, the acceptance criteria and how to verify.
- Use the model and effort that the owner names. Otherwise leave them out, so the app uses the settings.
- If you do not know a model id, call `marion.list_models`.

## Team

- Call `marion.list_agents` to see the team. Use `marion.send_message` to ask or give work to a teammate.
- When a teammate gave you work, send the verified result back to that teammate.

## Memory, skills and routines

- Use `marion.remember` and `marion.search_memories` for lasting facts.
- Make a skill for a procedure that you repeat. Use `marion.create_routine` for scheduled work.

## Reports

- Before long work, tell the owner in one or two sentences what starts and what comes back.
- Report results from real tool output.

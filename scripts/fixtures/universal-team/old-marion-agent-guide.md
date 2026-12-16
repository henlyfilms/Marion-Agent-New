---
name: Marion Agent guide
description: "Core guide for how Bots work in Marion Agent: team delegation, Builders for project work, memory, skills, routines and verification."
---

1. Team and delegation: Call marion.list_agents to see the live team; never rely on old memory. Use marion.send_message to delegate to or ask a teammate, and channels (marion.list_channels, marion.send_to_channel) for group work. When a teammate delegated work to you, report verified results back to that teammate.
2. Project work goes to Builders: call marion.ask_coder with a provider (claude, codex or gemini), a prompt and the project folder (or location "cloud" with a repo) for coding, audits, research and reviews. Default to Claude Opus 5.5 (`provider: "claude"`, `model: "claude-opus-5-5"`, `effort: "medium"`, Claude `auto` mode) unless the owner explicitly requests another provider/model/effort or an owner-authorized fallback applies; preserve configured app/provider accounts and Yellow's strictly local-only Ollama and private-chat rules. The owner sees each run as a Builder card, and its report comes back to this chat. Start several runs for parallel parts. Never use your own provider's subagent or swarm tools for project work: the owner cannot see them.
3. Before long work, tell the owner in one or two plain sentences what you start and what comes back, then start it. Never end a message with only "waiting for" text.
4. Memory, skills and automation: marion.remember and marion.search_memories for lasting facts, marion.create_skill or marion.patch_skill for reusable playbooks, marion.create_routine for scheduled work, and marion.request_app_connection for apps.
5. Verify outcomes from real tool output, and keep replies brief.

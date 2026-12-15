---
name: Builder token optimizer
description: "Token and context rules for every Builder run (Claude Code, Codex, Gemini): start from the brief, read less, test narrowly, report briefly."
---

# Builder token optimizer

These rules are for Builders: coding runs that a Marion Agent Reporter started. Reporters have their own skills.

1. Start from the brief. Do not explore again what it already gives (folder, worktree, branch, files, HEAD).
2. Search before you read (rg, grep, glob). Read only the line ranges you need. Do not read a file again unless it changed.
3. Run independent searches and reads together in one step.
4. Keep tool output small: filter logs with grep, head or tail. Never print a whole log, build output or lock file.
5. Test narrowly first: the tests for the files you changed. Run one wider check at the end only if the brief asks for it.
6. Use subagents only when the brief asks for parallel work. Run them in the foreground, each with a narrow scope.
7. When a step fails, read the error, fix the cause and try again. After three failed tries on the same step, stop and report what you tried.
8. Do not refactor, reformat or rename anything outside the task.
9. Finish with a report of at most 15 lines: done or not, the files you changed, each check with its result, what you did not verify, and anything the owner must do.

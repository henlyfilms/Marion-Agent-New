# Security

Marion Agent is a personal app for one owner. Report a problem privately to the repository owner
through GitHub's **Security → Report a vulnerability** flow. Do not open a public issue.

The app keeps these boundaries:

- Electron sandboxing, context isolation, navigation policy, and IPC sender validation.
- The page preload of browser tabs has no IPC and exposes no world.
- Attachment realpath, MIME, size, quota, and managed-protocol checks.
- Queue serialization, idempotency, crash reconciliation, and atomic persistence.
- Secret redaction on logs, exports and sends, and cleanup of agent child processes.
- Approvals: a declined, stopped or expired approval never runs.

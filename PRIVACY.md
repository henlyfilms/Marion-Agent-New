# Privacy

Marion Agent is a personal desktop app for one owner on one Mac. It is local-first, but it is not
offline-only.

## Data that stays on the Mac

Agents, their workspaces, memories, skills, conversations, attachments, routines, workflows, browser
data, the vault, settings and logs stay on the Mac that runs Marion Agent. The local SQLite database
is the source of truth. Secrets are kept encrypted with the macOS keychain.

Local diagnostics (logs, the trace file, resource samples and exported diagnostics archives) are files
on the Mac. Marion Agent does not upload them. A diagnostics export goes only where the owner saves it.

## Outbound connections

Marion Agent connects only to these destinations:

- **Model providers** that the owner connects (for example Anthropic, OpenAI, Google or a custom
  OpenAI-compatible endpoint). Prompts, files and tool results of a turn go to that provider. Each
  provider handles them under its own terms.
- **Pages that agents open** in the built-in browser, and sites that the owner opens.
- **MCP servers that the owner adds**, such as Marion Life or Composio, and the sign-in pages of those
  servers. An MCP sign-in returns to a loopback address on the Mac (`http://127.0.0.1`) or to the
  app's own link; no relay service is used.
- **Provider CLI and package downloads** from the provider's own release source, when the owner
  installs or updates a provider.
- **The app update feed**, to find and download new versions of Marion Agent.

## No telemetry

Marion Agent sends no product analytics, error reports, crash reports or usage data to any service.
It does not send data to OpenBot services. Crash dumps stay on the Mac.

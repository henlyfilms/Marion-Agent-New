# Integrations and sign-in

Each section has a working example with real file paths.

- [How a sign-in reaches Marion Agent](#how-a-sign-in-reaches-marion-agent)
- [Add a provider](#add-a-provider)
- [Add an application](#add-an-application)
- [Add a connector](#add-a-connector)

## How a sign-in reaches Marion Agent

The computer that runs Marion Agent keeps every grant. A sign-in uses one of these kinds:

| Kind | Example | On this computer |
| --- | --- | --- |
| Device code | Codex (`codex-device`), Grok, Cline, Kimi, Muse, the GitHub connector | The user types a short code on the provider's page. Nothing comes back to Marion Agent. |
| Pasted code | Claude on Linux (`cli` / `paste`), Cursor (`cli` / `link`) | The page shows a code, and the user pastes it into Marion Agent. |
| CLI-owned browser login | Claude (`auth login`), Codex, Gemini (`acp-authenticate`) | The provider's CLI opens the browser and takes its own callback. |
| Deep link | Slack, Discord (`marion://slack-workspace`, `marion://discord-guild`), MCP fallback (`marion://mcp-auth`) | A hosted page ends in an `marion://` link, which reaches only the computer that opened it. |
| Terminal | Pi | Marion Agent opens the CLI in a terminal on the host ([`provider-terminal-login.ts`](../../src/backend/provider-terminal-login.ts)). |

The sign-in kinds of providers are in `ProviderSignIn` and `ProviderCodeSignIn` in
[`provider-drivers.ts`](../../src/backend/provider-drivers.ts). The kinds of applications are the
`auth` kinds of a catalog entry: `link`, `key` and `local`.

### How an MCP sign-in renews and ends

`McpOAuth` ([`mcp-oauth-provider.ts`](../../src/backend/mcp-oauth-provider.ts)) renews a token
before a thread start or a test, with no browser. The renewal calls `refreshAuthorization` of the
SDK, not `auth()`, so it never registers a new client. The answer of the token endpoint sets what
stays:

| Answer | Tokens | Client registration | Sign-in app, discovery | Row |
| --- | --- | --- | --- | --- |
| New token set | Replaced | Kept | Kept | Signed in |
| `invalid_grant` | Dropped | Kept | Kept | Sign-in needed (`lostAt`) |
| `invalid_client`, `unauthorized_client` | Dropped | Dropped | Kept | Sign-in needed (`lostAt`) |
| No network, a server error, a timeout | Kept | Kept | Kept | No change |

A dropped token is not handed to an agent: `accessToken` answers `null`. The IPC
`McpSignInState.needsSignIn` tells the panel to show the sign-in badge and the Sign in button with
no test. The frozen `mcp-sign-in-v1` wire keeps only `mcpServerId` and `signedIn`.

Sign-out and removal delete the local tokens first. Then Marion Agent sends one best-effort RFC 7009
request per token, refresh token first, to the `revocation_endpoint` of the authorization server.
The request goes through `secureOAuthFetch`, with the client authentication of the registration and
a 5-second limit. A failure is logged with the origin and the status only, and is not shown.

`secureOAuthFetch` limits each OAuth request: the body is at most 1 MiB, and the answer must come in
20 seconds. The outer deadlines stay. A request to the MCP URL itself is MCP traffic, because the
probe uses the same fetch for the transport, so it has no size or time limit. When the host of the
MCP URL resolves only to public addresses, each OAuth host (metadata, authorization server, token,
registration and revocation endpoints) must also resolve only to public addresses, or the request
fails with `error.backend.mcpOAuthPrivateEndpoint` before it connects. A failed lookup also stops
the request. A LAN or localhost MCP URL has no such check. The check does not pin the address, so
DNS can change between the check and the connection; this residual risk is accepted.
Run `bun run test:mcp-oauth` to check the sign-in paths against a local authorization server.

### More than one account of one MCP server

An app on a fixed address that signs in with a browser, such as Notion, can have more than one
account. Each account is one http row on the same address. The row name is the account name, and a
message tags the account with `@<row name>`.

| Part | Rule |
| --- | --- |
| Address | The first account keeps the listing URL and name, so a released client still finds it. Add account adds `#account-<id>` to the URL ([`mcp-accounts.ts`](../../packages/contracts/src/mcp-accounts.ts)). A row from before accounts has no fragment and keeps its sign-in. |
| Sign-in | `McpOAuth` keeps one record for each address with its fragment (`mcpOAuthAccountKey`). Discovery, registration, tokens and revocation use the address without the fragment, so the fragment never leaves the computer. |
| Provider | `McpGateway.endpoint` removes the fragment. The proxy target keeps it, so a token refresh reads the sign-in of that account, and the proxy removes it before each request. The proxy route is a digest of the row id and its URL, so each account has its own route. |
| Own sign-in | A new row on an address that another row signs in with gets its own `#account-<id>`, so it never takes the sign-in of the other row. The MCP server form and the Marketplace install add it to the draft before the first test or sign-in (`withOwnMcpAccount`). `McpGateway.accountConfig` applies the same rule at each save and before the agent tool `save_mcp_server` tests a server, so a plain address from an older client also gets its own account. An edit keeps the account of the row unless the row moves to an address that another row uses. Rows that already share an address keep their shared sign-in. To split them, edit one row and add `#account-<name>` to its address. |
| Catalog | `isPluginAppConfig` gives each row with an account fragment to the catalog app, whatever its name. A row with no fragment needs the catalog name, so it has no Rename. Disconnect removes all accounts of the app. |

Run `bun scripts/mcp-oauth-store-e2e.ts` to check that two accounts keep separate sign-ins, and
`bun run test:mcp-own-sign-in` to check that a new row on a used address gets its own account.

### Who gets each MCP server

A host with `mcp-access-v1` keeps one entry for each MCP server in
[`mcp-access-store.ts`](../../src/main/mcp-access-store.ts), a preference file with no migration.

| Part | Rule |
| --- | --- |
| Agents | `agents: null` gives the server to each agent, also to a new one. A list gives it only to those agents. `AgentService` applies the list when it gives the enabled servers to a provider session. |
| Members | `everyone` and each role have a level: `none` hides the server and refuses it, `use` gives the rights on a server of another person, `manage` gives the rights of the person who added it. A member gets the highest level. An owner, an admin and the person who added the server always manage. |
| `none` | The host leaves the server out of the list and out of the sign-in states, and it refuses a change, a test, a sign-in and a sign-in status for the server. The host also refuses the member each saved row (new or moved), test, sign-in status and sign-in state on that address, with any account fragment, the member's own rows included. |
| Revision | The snapshot has a `revision`, and a replace names the one that the client read. Each replace adds 1. When another admin saved first, the host answers 409 `error.team.mcpAccessStale` and changes nothing; the client reads again. |
| Sessions | A replace that changes the agents of a server gives each agent a new provider session. A replace of the levels only does not. |
| Client | The Marketplace page of a connected app or custom server shows the Agents and Roles sections when `serverCanAdminister(server, "mcp-access-v1")` is true. |
| Damaged file | Each server is closed to agents and members until an owner or admin saves its access. |
| Not covered | Access for each tool. The built-in entries (Computer Use, the GitHub connector) have no MCP row, so each agent gets them, also after a damaged file. The MCP management tools of an agent do not apply the agent list. |

### How many MCP servers a host keeps

A computer keeps up to 100 MCP servers (`INPUT_LIMITS.mcpServers`). Disabled rows count too. The
released codecs of `mcp-servers-v1` and `mcp-sign-in-v1` read at most 32 rows in one list, and they
are frozen. The rows and the requests keep their frozen shapes.

| Peer | Rule |
| --- | --- |
| Client with the capability | Reads lists of up to 100 rows. |
| Transfer file | An export can hold up to 100 rows. An app before this change refuses the Settings section of a file with more than 32. |

### How an agent reaches a signed-in MCP server

An agent never gets an OAuth token. `McpGateway.endpoint` gives a provider a route of
`McpOAuthProxy` ([`mcp-oauth-proxy.ts`](../../src/backend/mcp-oauth-proxy.ts)) for each http row
that has a sign-in on this computer, or a sign-in that the server ended, and no `Authorization`
header that the user typed. The GitHub row keeps its own proxy. Other rows, stdio rows and the Test
probe are not changed.

| Part | Rule |
| --- | --- |
| Address | `http://127.0.0.1:<port>/mcp/<route>/<agent>`. The route is a digest of the row id and its URL, so a changed URL is a new route. The agent segment is a digest of the agent id (`mcpOAuthProxyAgentKey`). `/mcp/<route>` with no agent segment stays valid: Codex sessions from before the segment hold it. |
| Bearer | An HMAC of the route and the agent segment with the proxy secret. A bearer opens one route for one agent only. It is compared with `timingSafeEqual` and registered for redaction. |
| Identity | The `clientInfo` of each `initialize` becomes `{ name: "marion", title: "<agent name> (Marion Agent)", version, websiteUrl }`; the name is read at each `initialize`, so a rename shows in the next session. With no known agent the title is `Marion Agent`. `User-Agent` is `Marion/<version>` unless the row sets one. A body that is not JSON, is a batch, or is larger than 64 KiB goes through unchanged. |
| Refused with 403 | A `Host` that is not `127.0.0.1:<port>` or `localhost:<port>`, an unknown path, a wrong bearer. |
| Upstream | The row's URL and its headers, with the current token. The provider's `Authorization` and cookies are not sent. Only same-origin 307 and 308 redirects are followed, at most 3. |
| Server answers 401 | One `McpOAuth.refreshAccessToken`, then one retry with the new token. |
| No sign-in | Each request gets JSON-RPC error `-32001`, notifications get 202, GET and DELETE get 405. The proxy never answers 401, so the provider does not start its own sign-in. |
| Server not reached | 502 with JSON-RPC error `-32603`. |

Each request reads its target from the enabled rows and the stored sign-in. Removing, turning off,
editing or signing out of a row refuses its route at once; there is no list of routes to keep
current. A proxy that cannot start drops the row from the hand-off with
`error.backend.mcpOAuthProxyUnavailable`. The raw token is never the fallback.

The port and the secret are kept encrypted in `marion-mcp-oauth-proxy-v1.json`. Codex keeps the
MCP configuration of a resumed thread, so the same address must work after a restart. When the
saved port is in use, the proxy takes a new port and a new secret, so the old bearers stop working.
The Codex tool manifest records the proxy address and the proxied rows; a change replaces the Codex
session at its next turn. A computer with no proxied row keeps its manifest.

Run `bun run test:mcp-oauth` to check these paths against a local authorization server and a local
MCP server.

## Add a provider

A provider is a coding agent CLI, such as Codex, Claude or Gemini. Read [Providers](providers.md)
first. The descriptor row and the driver are the start; the type checker then names most of the
other places.

1. **Descriptor.** Add the id to `AGENT_PROVIDERS` and a row to `AGENT_PROVIDER_DESCRIPTOR_TABLE` in
   [`packages/contracts/src/agent-providers.ts`](../../packages/contracts/src/agent-providers.ts):
   `displayName`, `cliName`, `authKind`, `signInMessage`, `localCodeSignIn`, `skillFolders` and the
   other fields. The table uses `satisfies Record<AgentProviderId, ...>`, so a missing row does not
   compile. Do not add to `AGENT_IDS_RESERVED_AT_RELEASE`: it is frozen.
2. **Driver.** Add a row to `BUILT_IN_PROVIDER_DRIVERS` in
   [`src/backend/provider-drivers.ts`](../../src/backend/provider-drivers.ts). Choose the sign-in: -
   `signIn`: `browser`, `cli-command`, `external`, `terminal`, `muse-device` or `acp-authenticate`.
   - `codeSignIn` (optional): `codex-device`, `muse-device`, or `cli` with flow `device`, `paste` or
   `link`. The dispatch is `#signIn` and `#startProviderCode` in
   [`provider-runtime.ts`](../../src/backend/agent/provider-runtime.ts). Reuse the helpers:
   [`acp-sign-in.ts`](../../src/backend/acp-sign-in.ts),
   [`cli-code-login.ts`](../../src/backend/agent/cli-code-login.ts),
   [`codex-login.ts`](../../src/backend/agent/codex-login.ts) and
   [`provider-terminal-login.ts`](../../src/backend/provider-terminal-login.ts).
3. **Backend.** `resolve<X>Cli` in `src/backend/cli.ts`, the state paths in
   `src/backend/process-confinement.ts`, `providerLabel` in `src/backend/agent/thread-items.ts` and
   `src/backend/agent/provider-diagnostics.ts`.
4. **Managed runtime** (when Marion Agent installs the CLI): `native-runtime.lock.json`,
   `scripts/agent-runtime-lock.ts`, and `src/main/provider-runtime-descriptors.ts`,
   `provider-runtime-releases.ts` and `provider-runtime-manager.ts`.
5. **Contracts and preload.** The `AgentAuthState` arm in `ipc-agent-status.ts`, then
   `src/preload/agent-decoding.ts`. A managed runtime also needs its line in
   `decodeProviderRuntimeSnapshot` (`ipc-provider-admin.ts`, with `decodeLaterRuntime`) and in
   `src/preload/provider-runtime.ts`.
6. **Renderer.** `SetupProviderPicker.tsx`, `ProviderSettingsSection.tsx`, `app-defaults.ts`, and
   the preview `mock-provider-runtimes.ts`.
7. **Logo.** The `ProviderLogoVariant` union and its SVG in
   [`packages/brand/src/ProviderLogo.tsx`](../../packages/brand/src/ProviderLogo.tsx), and the color
   in `packages/brand/src/tokens.css`.
8. The host status row names the provider, and the code sign-in, key and runtime routes take its id.
   Do not edit the frozen lists of a released capability.
9. **Text and docs.** Error keys in `error/provider.ts` and onboarding text in all languages
   ([docs/i18n.md](../i18n.md)). A section in [Providers](providers.md), and a
   `changelog.d/<branch>.md` file.

**Worked example: Codex browser sign-in.** The driver row uses `signIn: { kind: "browser" }`.
`CodexLoginFlow.startBrowser` in [`codex-login.ts`](../../src/backend/agent/codex-login.ts) asks the
Codex app-server for `account/login/start`, gets `authUrl`, and opens it with `openExternal`. The
Codex CLI takes the loopback callback by itself. For another computer, the row also has
`codeSignIn: { kind: "codex-device" }`: the host starts a device code, and the client shows it.

The host runs the same `startBrowser` in `"relay"` mode, so `openPage` keeps `authUrl` and opens no
tab. The client opens the page in its own browser and listens on the port of the page's
`redirect_uri` (1455 in current Codex releases). The host replays the callback query to the Codex
listener on that port.

To relay a new provider, add it to `SIGN_IN_RELAY_PROVIDERS` before the capability ships, and give
the host its page:

- A CLI that honors `BROWSER`: run it with `captureBrowser` from
  [`browser-capture.ts`](../../src/backend/agent/browser-capture.ts). Claude does this.
- An ACP agent that prints its link: the `acp-authenticate` capture. Gemini does this.
- A CLI that returns the page address, such as the Codex app-server: give it to `openPage`.

A CLI that opens its own browser and honors no `BROWSER` cannot be relayed. Give it a code sign-in.

## Add an application

An application is an MCP server that the Marketplace installs, with optional skills. The source
is one folder per plugin in [`marketplace/plugin-catalog/`](../../marketplace/plugin-catalog/README.md).

1. Add `marketplace/plugin-catalog/plugins/<slug>/plugin.json`, and add the slug to `order` in
   `catalog.json`. The fields are `slug`, `name`, `tagline`, `description`, `category`,
   `creatorName`, `iconUrl`, `version`, `prompts`, `apps`, `skills` (`[]` for now) and the policy
   URLs. The types are in [`scripts/build-plugin-catalog.ts`](../../scripts/build-plugin-catalog.ts).
2. Each app has a `server`: `http` with a `url`, or `stdio` with a `command` and `args`. Its `auth`
   names how the user connects:
   - `link`: a browser sign-in. Marion Agent is the OAuth client (`McpOAuth` in
     [`mcp-oauth-provider.ts`](../../src/backend/mcp-oauth-provider.ts)): discovery, dynamic
     registration or a client metadata document, PKCE and refresh. The tokens stay in encrypted
     storage. No bridge program.
   - `key`: one or two fields that go into a `header` (http) or an `env` value (stdio).
   - `local`: steps that the user does on the computer that runs the server.

   A `stdio` app that drives Apple apps through AppleScript lists them in `macAutomation`
   (`calendar`, `contacts`, `mail`, `notes`, `reminders`, `messages`, `safari`). On a Mac that runs
   the server, the listing page can then ask macOS for each app at install
   ([`mac-automation.ts`](../../src/main/mac-automation.ts)). Never put a secret in the catalog. The
   user types it in the connect dialog. 4. Do not edit them by hand. For an `http` server, run `bun
   run test:mcp-catalog` ([`mcp-catalog-smoke.ts`](../../scripts/mcp-catalog-smoke.ts)). It connects
   to the live servers with no account and writes `.marion-build/mcp-catalog-smoke/report.json`. It
   needs the network, so it is a manual run and not a CI gate.

The smoke checks an `http` server with no `auth` or with a `link` flow. It skips `stdio` servers and
servers with only `key` or `local` flows: they need the user's key or computer. Add or keep an entry
only when the smoke passes for it:

| `auth` | The server must |
| --- | --- |
| None | Answer `initialize` with no credential. |
| `link` | Refuse `initialize` with a 401 and a `Bearer` challenge. Publish protected-resource metadata that names an authorization server. That server's metadata lists a `registration_endpoint` or sets `client_id_metadata_document_supported`, and lists `S256` in `code_challenge_methods_supported` and the `code` response type. Its endpoints use https and public addresses. |

A `link` server with neither fails: each user would have to register a sign-in app first. Use a `key`
flow for it, or leave it out. The smoke reads metadata only. It never registers a client and never
sends a credential.

A server that does not register Marion Agent by itself needs a **sign-in app**: an OAuth app that
the admin registers with the provider. The user enters its client ID in the "Sign-in app" section of
the MCP server
([`McpSignInAppSection.tsx`](../../src/renderer/src/features/servers/McpSignInAppSection.tsx)). The
callback URL is `http://127.0.0.1:28417/mcp-auth`.

**Worked example: Linear** (`marketplace/plugin-catalog/plugins/linear/plugin.json`):

```json
"apps": [
  {
    "id": "app-linear-mcp",
    "name": "Linear",
    "description": "Issue search, triage, status updates, and issue creation, over Linear's MCP server with browser sign-in.",
    "iconUrl": "https://linear.app/favicon.ico",
    "server": {
      "name": "linear",
      "transport": "http",
      "url": "https://mcp.linear.app/mcp",
      "auth": [{ "id": "linear-oauth", "kind": "link", "label": "Sign in" }]
    }
  }
],
```

On this computer, Connect opens Linear's page in the browser and the grant comes back on port 28417.

## Add a connector

A connector links Marion Agent to an outside account for all agents. Each one has a main-process
service, an IPC contract, a renderer controller and a panel. Marketplace › Apps, the chat
suggestion card and the browser client read one list, so a connector shows the same
state on each of them.

| Connector | Service | Sign-in | Contract |
| --- | --- | --- | --- |
| Slack | `src/backend/messaging/slack/` | Hosted OAuth in the account Worker, which ends in `marion://slack-workspace` with a sealed grant | `slack-workspace-grant.ts`, `ipc-messaging.ts` |
| Discord | `src/backend/messaging/discord/` | The same, with `marion://discord-guild` | `discord-guild-grant.ts`, `ipc-messaging.ts` |
| Telegram | `src/backend/messaging/telegram/` | A one-use link code in a `t.me` link. No OAuth | `telegram-app.ts`, `ipc-messaging.ts` |

To add a connector:

1. Add the IPC contract in `packages/contracts/src/ipc-<name>-connector.ts`, the handlers in
   `src/main/ipc/<name>-connector-handlers.ts` (read [src/main/ipc/AGENTS.md](../../src/main/ipc/AGENTS.md)),
   the preload decoders and the preview mock.
2. Add the service in `src/main/<name>-connector-service.ts`. Keep its secret in encrypted storage,
   and call `registerSecretValue` on every token before the first log line.
3. A deep link (`marion://...`) reaches only the computer that opened the page. Add its kind to
   [`deep-link-router.ts`](../../src/main/deep-link-router.ts), and keep a grant out of the
   renderer.
4. Add the id to `CONNECTOR_IDS` and its entry to `CONNECTORS` in
   [`connectors.ts`](../../packages/ui/src/features/connectors/connectors.ts).
   [`connector-access.ts`](../../src/renderer/src/features/connectors/connector-access.ts) reads it;
   no surface has its own gate.
5. Add its name, tagline, Marketplace category and mark to `CONNECTOR_LISTINGS` in
   [`connector-catalog.tsx`](../../packages/ui/src/features/connectors/connector-catalog.tsx), its
   panel to `ConnectorDetail` and `ConnectorDetailPanel`, and its row state to `connectorSummary`.
6. Add a controller (`ConnectorController` in
   [`connector-controller.ts`](../../src/renderer/src/features/connectors/connector-controller.ts)),
   with `createConnectorActions` for its actions, and create it in `createConnectorSet` in
   [`connector-registry.ts`](../../src/renderer/src/features/connectors/connector-registry.ts).
   `connect` is the one-click Connect of a Marketplace card; leave it out when the panel must ask
   for input first. `watch` follows a state that changes with no event from main. The type checker
   names each place that still misses the new id.
7. Add the text keys in all languages and a `changelog.d/<branch>.md` file. Update `PRIVACY.md`
   when the connector sends new data out.

[`connectors-context.tsx`](../../src/renderer/src/features/connectors/connectors-context.tsx) makes
two registries on the desktop: one for the server on screen (Marketplace and chat cards) and one
for the server whose settings are open. The browser client makes one in `WebWorkspace.tsx`. A
registry gives each connector its access: `available` with its controller, `local-only`,
`hidden`, `unsupported` (such as GitHub with no GitHub App), or `loading` before the first read.

- **GitHub**: the host runs the device flow. The client shows `userCode` and opens
  `verificationUri`. The host sees the sign-in by itself.
- **Slack and Discord**: the host answers the install page and a `nonce`, and opens nothing. The
  client opens the page. The install ends in an `marion://` link on the client, with a grant that is
  sealed to a one-use key of the host. `RelayedMessagingInstalls`
  ([`relayed-messaging-installs.ts`](../../src/main/relayed-messaging-installs.ts)) sends the grant
  with `messagingComplete` only to the server whose install this computer opened, and only once. The
  client cannot open the grant.
- **Telegram**: the client opens the `t.me` link. There is no callback.
- No route carries a token. The overview drops the bot token.

The host keeps the list in `projection_messaging_allowed_roles`. An empty list lets everyone. With a
list, `MessagingService` ignores a mention from a member who has none of the roles, before it reacts
or posts. Signal passes the author's role IDs with each mention; a mention from an older Signal has
none, so a server with a list ignores it.

The host runs the WhatsApp session and keeps its keys. A link answers the QR code text or the
pairing code that the host's session got, and the client shows it and reads `linkState` while it
waits. The other routes read the numbers, the allowed contacts and groups, and the pairing requests,
and set them, and add the WhatsApp Orchestrator on the host's default model. The client uses the
same WhatsApp page through `hostWhatsAppPort`
([`whatsapp-connector.ts`](../../src/renderer/src/features/connectors/whatsapp-connector.ts)). No
route carries a stored key; the QR code text holds the one-use secret of its link.

The setting is on by default and is kept with the number's connection values, so it needs no
migration. With the setting off, `MessagingService` posts no “Waiting” and no “Working on it…” line
and edits no progress into one: the reaction shows that Marion Agent read the message, and the
answer is the only post. A request that is given to a teammate or stopped, or that ends without an
answer, posts no line and leaves only its reaction. An error still posts its line (“Too many
requests are waiting”, “Marion Agent could not finish this request”), so the person knows that it
did not succeed. A reply of `stop` still stops the request; in a group, the person replies to their
own request, because there is no status post to reply to. The released `whatsapp-connector-v1`
overview cannot carry the value, so a client reads this list and merges it
(`withWhatsAppWorkingMessages`). A client hides the switch while the host does not have the
capability. Only protocol 9 peers get it.

The setting is on by default and is kept with the number's connection values, so it needs no
migration. `MessagingService` reads it at each reaction, so with the setting off a WhatsApp message
gets no reaction, and the posts do not change. A removal still goes out, so a request that started
before the setting went off loses its 👀 at its end. In a quiet chat of a personal number, a failed
or stopped request then shows nothing to the other person. With both this setting and “Working on
it…” off, only the answer shows that Marion Agent read the message. A client reads this list and
merges it into the released overview (`withWhatsAppStatusReactions`), and hides the switch while the
host does not have the capability. Only protocol 9 peers get it.

Each allowed contact and group has a mode: “Can give work” (`reply`, the default) or “Read only”
(`read`), in the `mode` column of `projection_messaging_allowed_senders` (migration 69). A message
from a read-only chat gets the `save` sender decision (`whatsapp-senders.ts`): Marion Agent saves
it, with its author and files, for `messaging_history`, and starts no turn, also for a mention or a
reply to a Marion Agent post. `WhatsAppSession` refuses each send to a read-only chat
(`place_read_only`) right before the socket sends it, so a reply, a reaction, a “Working on it…”
line, a deletion, a `messaging_post` and a send that waited in the chat queue when the mode changed
all stay out of the chat. `messaging_list_places` marks the place with `readOnly`, and
`messaging_post` tells the agent to answer in its own conversation. An older release refuses a
database at version 69, so a downgrade cannot make a read-only chat answer again. A client merges
the list into the released overview (`withWhatsAppReadOnly`), and shows the mode only while the host
has the capability. Only protocol 10 peers get it.

It links only with a pairing code, because the WhatsApp app on the same phone cannot scan a QR code
on its own screen. The link page reads `linkState` every second while it waits, and cancels the link
when the person leaves the page before `linked`. A host older than this capability shows no WhatsApp
row.

A server often has no screen for the 1Password app, so an owner or admin pastes a service account
token in Marketplace › Apps › 1Password. The token goes to the host once, in `connect`. The host
checks it with 1Password and keeps it in its own encrypted store. No answer carries it. Status and
disconnect act on that host only. A host older than this capability hides 1Password.

## Agents on the member's Chrome (host side)

- **Presence.** The extension sends `POST /v1/client-browser/presence` (`{ sharing, tabs }`, at most
  50 tabs) when sharing starts or changes, and every 30 s. `ClientBrowserHub`
  (`src/main/client-browser-hub.ts`) keeps it per member and logical session. The newest session of
  a member that started to share gets the commands.
- **Commands.** The hub sends each command as the `client-browser-command` event to the event
  connections of that session that read the capability, and to no other member. The extension answers
  with `POST /v1/client-browser/result`. The hub accepts the answer only from the same member and
  session, waits at most 120 s (the person's approval included), and stops waiting when the tool call
  is cancelled. A command that the contract decoder refuses never leaves the host, because the client
  closes its event stream on a malformed event.
- **Tools** (`src/backend/agent/client-browser-tools.ts`). A shared tab has the id `chrome:<member
  key>:<Chrome key>:<tab id>`; the member key is a short hash of the member id, and the Chrome key a
  short hash of the session that shares the tab, so a command reaches only the Chrome that listed
  the tab (else `not-found`). Such a turn gets a note in its prompt to work in that Chrome, and
  `list_tabs` adds the shared tabs of each Chrome of the one person who requested it
  (`#turnRequesters`). `open` with `browser: "chrome"` opens a tab in that person's newest shared
  Chrome. A message from the Marion Agent app or the web app, a routine run, or a message from
  another agent reaches no Chrome, and the agent instructions do not mention Chrome. On a Chrome
  tab, only `snapshot`, `screenshot`, `navigate`, `click`, `type`, `press`, `scroll`, `wait_for` and
  `close_tab` run; each other tool (Vault, secrets, takeover, uploads, `evaluate`, `run_script`)
  gets a refusal, and so do a role target and `nth`.

### The extension side

The extension (`apps/browser-extension`) shares the user's open web tabs while the user is signed in.
There is no switch to stop it. A tab that an agent works in joins the Chrome tab group "Marion Agent" of its
window.

- **Worker** (`src/client-browser-worker.ts`). Only the worker can use `chrome.debugger`, so it owns the
  group, the approvals and the commands. Sharing is always on; `marion.client-browser.sharing.v1` keeps
  only the ID of the Marion Agent group, and the worker ignores an `{ off: true }` that an older version
  stored. The worker
  answers the presence (the open web tabs, the active tab first, at most 50), and tells the page with
  the connection when a tab opens, closes or changes. A command groups its tab on attach, unless the tab
  is in another group.
- **Connection** (`src/client-browser-link.ts`). The page that holds the server connection (the side
  panel, else the offscreen page) sends the presence when it changes (at most once in 5 s, and an
  unchanged presence only every 30 s) and at once after a reconnection. The offscreen page does not
  close when it is idle, and the worker opens it when the last panel closes or the browser starts.
- **Commands** (`src/client-browser-executor.ts`). CDP 1.3 on any open web tab: it attaches on demand,
  puts the tab into the Marion Agent group of its window, and detaches after 30 s with no command. Page
  scripts run in one isolated world per tab, made again after a navigation. `snapshot` keeps a map from
  each `ref` to its element in that world, where page scripts cannot change it. A command gets `not-found` for a closed tab. The X agent's chat of each post is kept for its notification (`marion.x-chats.v1`,
  the newest 20), and becomes the chat to open only when the user clicks that notification.
- **Approvals.** Before a command, the worker checks the site (origin) of the tab or address. A site
  that is not in `marion.client-browser.sites.v1` gets a card in the side panel (Allow once / Always
  for this site / Deny), or a notification when no panel is open. The card waits 100 s, then the
  command fails with `timeout`. A command also has a deadline 10 s before the host gives up on it
  (120 s from its arrival): after the deadline it does not act, so the agent is never told "timeout"
  for an action that then runs. These ask every time, also on an allowed site, and have no "Always":
  typing into a password field, a field with `autocomplete="cc-*"`, or a field inside a frame or a closed shadow root, which the extension cannot see into (card and login fields are often there); fields in an open shadow root are checked as usual; a download; and a click, key,
  `navigate` or `open` on an address whose path has `oauth` or `authorize` and that has a `client_id`
  parameter. `chrome.debugger` cannot stop downloads (`Page.setDownloadBehavior` is a browser-level
  command that an extension may not send), so the worker uses `chrome.downloads.onDeterminingFilename`:
  for 30 s after an agent acts on a site, Chrome holds each new download from that site (by referrer or
  address) until the person answers. Allow once lets it go on; Deny or no answer cancels it. A download
  link asks before the click. A download that the person starts on such a site in those 30 s asks too.
  A browser that Playwright drives skips the listener, so this check runs in a Chrome that Playwright
  only connects to.

While an agent works in a tab, the executor draws an overlay in the page (`pageOverlay`): a glow
around the page with "<agent> is using this tab", and a cursor that glides to each click or field
(350 ms) with a ripple on the click. It is a shadow root on `<html>` with `pointer-events: none`, so
snapshots (which read `document.body`) and clicks do not see it, and it is hidden while the agent takes
a screenshot. Styles go through the CSSOM and motion through the Web Animations API, which a page's
CSP and Trusted Types allow. It is removed when the debugger detaches, and fades out by itself 36 s
after the last command, also when Chrome's Cancel bar detached the debugger first.

The extension E2E (`scripts/browser-extension-e2e.ts`, step 6b) shares a local page and lets the agent
click its button through the card.

Chrome Web Store permission notes (for the store listing):

| Permission | Justification |
| --- | --- |
| `debugger` | When the user shares tabs, the user's own agents read and use the user's open tabs (page text, screenshots, clicks and typing), after the user allows each site. Chrome shows its debugging bar while it is attached. |
| `tabs` | Lists the address and title of the user's open tabs for the user's agents, and opens or closes a tab when an agent asks. |
| `tabGroups` | Puts the tabs that an agent works in into the "Marion Agent" tab group, so the user sees them. |
| `downloads` | Holds a download that starts on a site where the user's agent works until the user allows it in the side panel, and cancels it when the user denies it. The extension does not read, open or list the user's files. |

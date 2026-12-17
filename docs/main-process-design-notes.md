# Main-process design notes

[The main-process instructions](../src/main/AGENTS.md) contain the active rules and file ownership
map. This document explains the decisions and the failures that led to them.

## IPC coverage and privileged imports

The main process runs with the user's full privileges. Agents already use `danger-full-access`;
Electron sandboxing, context isolation, navigation policy and sender validation protect the process
boundary that remains. A renderer feature must be assessed as a capability available to a
compromised renderer.

IPC domain modules return typed handler groups. Missing endpoints produce `TS2741`; extra endpoint
names produce `TS2353`. Missing groups in `registerIpcGroups` also produce `TS2741`. This replaced a
source scan that found modules which the dispatcher did not call. Removing both a registrar import
and its spread now fails compilation.

The payload binding types make `(input: unknown) => Result` incompatible with the no-payload
`() => Result` form. This requires an explicit decoder. Decoding follows sender validation so an
untrusted frame cannot reach a parser.

`ipc-channel-coverage.test.ts` restricts the name `ipcMain` to `trusted-ipc.ts`, which holds the
sender check. An aliased import elsewhere could otherwise register a handler without a sender check.
The test restricts the trusted wrapper names to `ipc/define-ipc-group.ts`: the wrappers accept string
channels, so direct use could create an endpoint outside the declared groups. Direct `IPC_ENDPOINTS.group.name` references keep
renderer sends visible to the same coverage checks.

`index.ts` calls `app.setPath`, `app.enableSandbox` and
`protocol.registerSchemesAsPrivileged` at module scope. Tests that import it need an Electron mock.
Source coverage tests read the file instead.

## Construction and shutdown

Service construction, windows, saved bounds, shutdown, development remote setup, session
configuration, renderer event forwarding and IPC handlers moved out of `index.ts`. The file keeps
lifecycle and dispatch work.

`createApplicationServices` remains one function because control-flow narrowing makes construction
order explicit: a service assigned to a `const` can satisfy later non-null constructor parameters.
Splitting it into stages would pass a roughly 15-field object between stages and restore ordering
hazards. It only constructs. Adding event wiring would require more inputs than outputs and invert
the dependency direction. A self-contained block with a few inputs, such as `createMessagingServices`,
can move to a helper in the same file that the function awaits at the same position; the helper keeps
its teardown ordinals.

Shutdown is largely in construction order, rather than reverse order. The browser host closes
before its picture-in-picture window. Provider runtimes stop before the agent service that owns
them. Teardown ordinals state this order beside construction instead of repeating it elsewhere.

Dependencies wired before `app.whenReady()` need getters because the services do not yet exist.
Capturing `null` there never recovers. The renderer forwarders and window module now read one
service handle each instead of eleven separate handles. Code wired during construction can receive
values directly. Both a getter and a nullable value can type-check, so the compiler cannot select
the correct lifetime.

A similar lifetime issue applies to windows: a constructor needs the current window, but a callback
that runs later must obtain it again. macOS can close and rebuild the main window without ending
the application.

## Background mode

"Always run in the background" registers a per-user LaunchAgent through `SMAppService`
(`app.setLoginItemSettings` with `type: "agentService"`). The plist ships in
`Contents/Library/LaunchAgents` (`build/launch-agent`, written by `backgroundServicePlist` and checked
by a unit test). It starts the same signed app with `--marion-background`, so one process owns
`marion.db` and `learning.db`. There is no helper program and `runAsNode` stays off. `KeepAlive`
restarts the app only after a crash (`SuccessfulExit` false), with `ThrottleInterval` 60. A start
loop in background mode ends with a notification and exit code 0, so launchd stops.

launchd restarts only a process that launchd started: the start at sign-in or after a restart of
the Mac. When the owner opens Marion Agent from Finder or the Dock, or turns the setting on, that
process is not under launchd, and a crash ends it until the next sign-in. A possible handover, not
built: when the setting goes on and no turn, mission, Builder run or upload is active, the app asks
`launchctl kickstart gui/<uid>/app.marion.agent.next.background` to start the launchd copy and quits.
The launchd copy finds no other instance, takes the single instance lock and opens the window
because the owner had it open. The risks are a short time with no app, and a lost window state.

The OS calls sit behind `BackgroundServiceRegistrar` (`src/main/background-service.ts`). Unpackaged
runs have no registrar, except with `MARION_TEST_BACKGROUND_SERVICE_FILE`, which selects a file fake.
Tests never register a real service.

A background start makes no main window. A `BrowserWindow` with no page still starts a renderer
process (about 64 MB in a measurement), so services take the main window through getters, and the
browser host makes a page-less host window only on first use. `showMainWindow` loads the page of a
page-less window before it shows it. A second start, the Dock, a link or a notification opens the
window in the same process (`BackgroundMode.enterForeground` sets the regular activation policy and
shows the Dock icon).

`BackgroundPark` (`src/main/background-park.ts`) watches the hide and close of every focusable window:
the main window, chat windows, the detached browser and picture in picture. When the last one goes
and the setting is on, the app goes to the accessory policy at once. The main window page stays
loaded for `BACKGROUND_PARK_DELAY_MS` (5 minutes), so a quick reopen is instant and loses nothing. A
window that shows again cancels the wait. Then the page must not be busy: a live microphone track
(`src/renderer/src/page-busy.ts` counts the tracks from `getUserMedia`) or an attachment import that
is still running keeps the page, and the check runs again after 30 seconds. The park loads
`about:blank` first, so `beforeunload` and `pagehide` run and the drafts of the chat and of Marion
Code are saved, and then destroys the window. When the browser host uses the window for its tabs,
the window stays hidden with `about:blank`. The Dynamic Island and agent dock windows stay open.
With the setting off, nothing of this runs: a close hides the window and keeps its page.

Cmd+Q closes to the background. Quit Marion Agent Completely (Option-Cmd-Q, or the menu bar icon)
quits at once when no bot works. When agents, missions or Builder runs work, it asks once and names
how many. A signal, sign-out or shutdown goes through `before-quit` and never waits for this question.

A restart passes the arguments from `relaunchArguments`: `--marion-background` is there only when the
app is in the background at that moment. An update install in background mode also writes
`background-relaunch.json`, so the relaunch starts in the background; with the window open the
update removes that file.

Events for all windows go through `broadcastToRenderers`, which sends each one to the phone once, also
when no window exists. `AbandonProcessGroup` keeps launchd from ending the new copy when a process that
launchd started restarts itself.

Known limit: saved browser tabs make the host window at start.

## MCP sign-in redirect address

An MCP server that asks its users to sign in sends the grant back to a redirect address. Marion Agent
registers that address with the authorization server (RFC 7591) and sends it again at `/authorize`
and at `/token`. The three must agree, or the authorization server stops the sign-in on its own
page, where Marion Agent can see nothing and can explain nothing. Canva does this: it accepts
`marion://mcp-auth` at registration and then answers `Invalid redirect URI.` at `/authorize`.

So `src/main/mcp-oauth-redirect-server.ts` listens on `127.0.0.1` and the address it listens on is
the redirect address. This is the loopback redirect of RFC 8252, and it is the form every signed-in
listing in the catalog accepts. `marion://mcp-auth` stays as the fallback for a machine where no
port can be bound, and `src/main/deep-link-router.ts` keeps that kind of link.

There is no configuration for a developer or for a packaged build:

- The port is the one the operating system gives, and it changes on each start. An authorization
  server must ignore the port of a loopback redirect, and the registration is dynamic, so no port
  is registered anywhere by hand.
- A stored registration that names a different address is replaced, but only for the attempt that
  needs the browser. `clientInformation()` in `src/backend/mcp-oauth-provider.ts` answers
  `undefined` when the stored `redirect_uris` do not hold this run's address, which makes the SDK
  register again. Two attempts never replace the registration: a silent refresh, and the exchange
  of a grant already in hand, which must use the `client_id` that grant was issued to.
- A sign-in that the user asked for does not refresh. `tokens()` gives the SDK the stored tokens
  without the refresh token until the grant is in hand, so a token that the server refuses opens
  the browser. Before, the SDK refreshed it, and a server that had ended the sign-in also refused
  the new token, so Sign in opened no page (#6975). A stored token that the server accepts still
  connects with no page. When tokens are on file, a registration that this sign-in makes stays in
  memory and is written with the tokens of its grant: the stored tokens keep the client that they
  were issued to, so a cancel or a timeout keeps the stored sign-in usable.
- `describeUnusableRedirectUrl` refuses an address that cannot receive a grant: an `https` address,
  or a plain-text address that is not on this machine.
- A registration endpoint that refuses the `127.0.0.1` address with `invalid_redirect_uri` or
  `invalid_client_metadata` gets one more registration with the `localhost` form of the same
  address (#5584). The MCP authorization specification names `localhost` redirects, and some
  servers accept only that name. The listener answers both names. A stored registration that names
  the `localhost` form keeps it: `redirectUrl` in `src/backend/mcp-oauth-provider.ts` sends that
  form at `/authorize` and at `/token`.
- A firewall can refuse an authorization page that names `127.0.0.1`, in the browser, where the
  app cannot see it (#6149). So when a sign-in opened the browser and no grant came back (a timeout
  or a cancel), or its page is still open when the user presses Sign in again, the next sign-in of
  that server registers the other name of the same listener. The record is kept in memory, for one
  attempt. A refusal of that name at registration gets the first name again. Sign-in apps and the
  client metadata document keep `127.0.0.1`.
- A second press of Sign in does not end the first sign-in (#10323). Both pages stay open, and the
  user finishes whichever page they see. Each attempt keeps its own `state`, PKCE verifier and
  client: the client that its page named, also when the other attempt registered another client
  since then. Its exchange sends that client and the address of its page, and its tokens are saved
  with that client. The first attempt that signs in ends the others as signed in. Cancel ends them
  all. An attempt that is still before its page when another one signs in opens no page. The client
  keeps the earlier page until its run ends, so its callback and a pasted address still reach the
  host. Runs that return to the same port share one listener, which closes when the last of them
  ends.
- Some firewalls block both loopback names (TradingView, #7230). After `localhost` gets no grant
  back, a sign-in in this computer's browser registers `marion://mcp-auth`, and the next one after
  that starts again at `127.0.0.1`. A refusal of the deep link at registration gets `127.0.0.1`, and
  then `localhost`. A sign-in that an in-app tab shows keeps the two loopback names: the deep link
  opens only in a browser of a computer that runs Marion Agent, and only while the operating system
  opens `marion://` in that app (`app.isDefaultProtocolClient`). A relayed sign-in does the same,
  except when the client starts it with `sign-in-relay-deep-link-v1`: its computer opens the link,
  and passes the callback to the relay by `state` (#9209). The deep link is sent only in the attempt
  that registered it, because builds before the loopback listener registered it too and Canva
  refuses it at `/authorize`.

## Remote services and released protocols

`remote-server-manager.ts` was 2,828 lines before its concerns moved to the flat `remote-server-*`
and `remote-*-decoding` family. The manager connects those modules through callbacks. The request
path does not need to know about the event stream, and the event stream does not need to know about
the error path. The callback connection preserves those dependency boundaries.

Four behavior rules explain the dispatch order:

- Compatibility runs first so an old client can read how to update instead of receiving 426 on
  every request.
- Remote-screen delegation precedes the protocol gate because a browser that loads the viewer
  sends no protocol header or token.
- Authentication precedes route selection so an unknown path without a token returns 401.
- The dispatcher handles unmatched paths and methods. Released clients receive 404 for a wrong
  method on a known path.

One dispatcher catch keeps unexpected errors visible to the logger and returns 500. A local catch
could incorrectly convert them to 400. There is one `HttpError` class because `instanceof` would
not recognize a second definition and would turn an intended 400 into 500.

The explicit `Promise<RouteOutcome>` return annotation produces `TS2366` when a route falls off the
end. This project has no `noImplicitReturns` guard. Without the annotation, inference can accept
`undefined`, which becomes a silent 404.

Host and preload decoders remain separate because they validate different trust boundaries.
Control-plane methods remain on `RemoteTeamDirectory` because they contact a different server from
the host.

`ipc-channel-coverage.test.ts` checks a name bijection between `decode*FromHost` under `src/main`
and `decode*FromMain` in the preload. A second test rejects a decoder that is a bare alias of its
twin. Review must still detect a wrapper that calls the other decoder.

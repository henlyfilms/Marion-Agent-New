# Computer Use

## Computer Use

Computer Use is `cua-driver`, a third-party MIT binary, and Marion Agent owns how it runs.
`cua-driver-runtime.ts` in the main process starts one long-lived `serve` daemon and holds it; each
provider CLI spawns its own short-lived `cua-driver mcp --socket` proxy against that daemon. All
screen capture, accessibility reads, and input posting happen inside the daemon, so the proxy's own
identity does not matter.

The daemon is spawned directly, and never through `open(1)` or `NSWorkspace`. macOS finds the
responsible process by walking up the launch chain, so a direct spawn puts Marion Agent at the top of it
and the user grants Screen Recording and Accessibility to Marion Agent rather than to somebody else's
helper. `CUA_DRIVER_EMBEDDED=1` tells the driver to stay on that path instead of relaunching itself
as its own application. Anything that launches the daemon another way breaks the attribution, which
is the reason the earlier Codex helper was replaced.

Startup calls `warmUp()`, which reads the state once and keeps the daemon only when both grants are
there. A user who granted them keeps the tools after a restart, and a remote request or a scheduled
task — neither of which opens a window — reaches them too. A user who granted nothing keeps no
process, and no prompt is raised either way: only using the driver asks for a grant. Every other
start is lazy, on a state read from the panel.

The control socket lives in the private per-user runtime directory, mode `0o700`, not in `/tmp`:
whoever reaches it can drive the whole desktop. It cannot live under `userData`, because
`sockaddr_un.sun_path` holds 104 bytes on macOS and an isolated development profile spends most of
them on the worktree hash. Windows uses a named pipe, which has no such limit; its name is random,
because Windows lets a second process add an instance to a name it can guess, and it is kept in the
profile so that it is random once rather than once per launch. The endpoint has to hold still: it
reaches each proxy as an argument, and the arguments are folded into the stored Codex tool
fingerprint, so a name that moves at each launch replaces every session after a restart. The command
has to hold still for the same reason: the packaged Linux build is an AppImage, whose resources are
mounted somewhere else at each launch, so there the proxies are given a link below the profile that
the runtime points at this run's driver.

One MCP entry reaches every provider. `CuaDriverRuntime.mcpServerConfig()` returns a config only
while the daemon runs, and `AgentService.enabledMcpServers()` appends it, which is the one function
Codex, Claude, and ACP all read. Two properties keep it there: the name is not in
`RESERVED_MCP_SERVER_NAMES`, which is a drop filter rather than a marker, and `workingDirectory`
stays empty, because ACP has no field for one, so an entry with one would vanish for ACP providers
with no error. Codex staleness needs no separate signal, because
`toolFingerprint` already folds the MCP entries and a changed fingerprint forces a replacement
session. `onMcpServerChanged` is what refreshes the agent runtimes, which deactivates every
stored provider session: the next turn starts a new one, which keeps the public thread and loses
what the provider held privately. So it reports two moments only — the entry appearing on a start a
user asked for, and the daemon dying under Marion Agent. It is quiet for a grant given while the daemon
serves, which changes the state and not the tool set; for the startup warm-up, which settles the
entry the stored sessions already had; and for the stop at teardown, which happens at order 55,
before the agent service at 110, and would otherwise deactivate on every quit the sessions the next
run is meant to resume.

`capabilities.computerUse` is pushed by main from the daemon's own permission answer. It is no
longer probed from Codex `plugin/list`, which is why the capability now reports the same state for
every provider.

The driver is packaged, not downloaded on demand, so it is pinned in `native-runtime.lock.json` like
the other native runtimes rather than managed like a provider CLI. The pinned file list is an
allowlist: `scripts/install-cua-driver.ts` copies only the named paths and checks each digest, so an
upstream layout change fails the build instead of shipping a surprise file. Each installer carries
only its own target. On macOS `mac.signIgnore` keeps the vendor's Developer ID signature, because
re-signing under Marion Agent's inherited entitlements would drop the Automation entitlement the driver
needs. A packaged build reads the copy under `resources/cua-driver` and nothing else, because the release
is pinned and signed against that build and an environment variable must not decide which program
drives the user's desktop; a release without the binary reports no driver. In a checkout
`resolveCuaDriver` also reads an override, an install directory and `PATH`, so a developer can point
`MARION_CUA_DRIVER_PATH` at another build.

Marion Agent draws the agent cursor in its own per-display overlays for every display layout. The
runtime starts `serve` with `--no-overlay`. The driver's overlay covers only the main display and
cannot follow a display connected after startup. Keeping cursor ownership in Marion Agent lets the
highlight controller add, resize, and remove display overlays without restarting the daemon or
changing provider sessions. The tap removes the driver's own cursor tools (`set_agent_cursor_*`
and `get_agent_cursor_state`) from the tool list: with `--no-overlay` they change nothing on the
screen, and on macOS they refuse. `move_cursor` stays, because Marion Agent draws its cursor at the
point of that call. A `click` or a `scroll` aimed at a window names a pixel of that window's last
`get_window_state` screenshot, not a desktop point. The tap keeps the `screenshot_width` of each
window from that answer and saves it with the point when the click passes. The cursor goes to the
window's top-left corner plus the point times the window width divided by that screenshot width,
as the driver computes it. A click that Marion Agent cannot place (no `window_id`, a point in a `zoom`
image, or no screenshot width yet) removes the cursor. A window that is not in `list_windows` gets
no cursor.
The driver tells agents to act through `run_steps`, which runs its steps inside the daemon, so the
tap reads the steps of that call in order, each as its own call. A step without a window gets the
window of the batch or of the last step that named one, as in the driver. A step that names its
window only by `app` or `window` title removes the cursor, because only the driver resolves it.
The driver skips the reads between the steps of a batch and does one read at the end. The tap keeps
the `screenshot_width` of that end read (`observation.state` in the answer) as of a direct read.

On macOS, driver 0.52.9 keeps no screenshot frame after a read that ends in
`ax_window_unresolved`: the window exists, but no accessibility window claims it, as with Premiere
Pro. Every pixel action on that window is then refused as `window_never_read`, also in the
foreground, and a new full read does the same again (#14480, upstream trycua/cua#6755). A
screenshot-only read (`include_accessibility_tree: false`, `include_screenshot: true`) has no
accessibility result to fail, so the driver keeps its frame. The agent instructions name that read
on macOS. When a driver release with trycua/cua#8117 is pinned, the rule can go.

On a Linux desktop where the driver uses its X11 routes (an X11 session, or XWayland without
`CUA_DRIVER_RS_ENABLE_WAYLAND`) and no separate agent display is set, the tap sends every input
call in the foreground. Background input on X11 adds an XInput2 master pointer and keyboard that
driver 0.52.9 keeps until the X server exits, and while it exists Chromium and Electron windows,
Marion Agent included, get no keys from the user's keyboard (#15359, upstream trycua/cua#7930). The tap
reads which tools take `delivery_mode` from the tool list, sets `delivery_mode: "foreground"` on
calls to those tools and on each `run_steps` step that names a mode, and leaves a request line that
it cannot parse, or that is too long, unchanged. It also removes `parallel_mouse_drag` from the
tool list, because that tool has no foreground route on X11. The agent instructions on that desktop
say that the app comes to the front for each action. `scripts/cua-driver-foreground-input-e2e.ts`
runs the real driver behind the tap on Xvfb and checks that typed text reaches an Electron window
and that no extra master device appears. When a driver release fixes trycua/cua#7930, the rewrite
can go.

A foreground window click is posted to the pid, and the mirror takes no pid-posted tap. Only the
desktop scope reaches it: a click and a scroll at a `get_desktop_state` point go through the global
HID queue, and a scroll first posts real `MouseMoved` events at the point. `get_desktop_state`
captures only the main display, so the agent first moves a mirror on another display there. The
mirror samples HID report state and misses a press shorter than one report, so the daemon gets
`CUA_DRIVER_CLICK_GAP_MS=60` on macOS, in place of the driver's 28 ms. oh-my-pi holds 60 ms and
mirroir-mcp 50 ms for the same reason. A longer hold also suits an `NSButton` tracking loop, which
the driver's own note says can miss a shorter one. When a driver release fixes the window routes,
the rule can go.

### Agent display on a server

`xsetroot` gives it an arrow pointer, because the default "×" of an empty display looks like an
error, and `-noreset` keeps the arrow.

`scripts/hosting/marion-desktop` starts Openbox on the agent display, with the configuration and
the flat light theme in `scripts/hosting/desktop/`. Before Openbox starts, `hsetroot` draws the
background: the dark color of the app (`#1a1a1a`) with the Marion Agent logo (`desktop/marion-logo.png`,
the lilac logo with a light name from `@marion/brand`) in the center, at each display size. Without
`hsetroot`, the white root stays, because a dark screen with no logo looks like no video.

Windows get title bars, and a click focuses and raises a window. A right-click on the empty screen or
on a title bar opens a menu: Terminal (`lxterminal`), Files (`pcmanfm`) and the open windows. A
maximized window thus does not hide the menu. Openbox takes only Alt+Tab, Alt+Shift+Tab and Alt+F4;
all other keys and mouse actions go to the window, so Computer Use input arrives as before. The
configuration has one desktop and no iconify action, so nothing moves the windows of an agent out of
view. The script starts Openbox again when it stops, and exits when the display stops or when
Openbox fails 5 times in a row. When the `openbox` package is missing, it does nothing, so a server
with the old package list keeps the bare display.

Programs from the menu run as the service user, as the agents do, so the Terminal item gives a shell
as that user. Openbox and the menu programs get the OOM value (500) and the nice value (10) of agent
processes, so a build in that terminal does not take memory or CPU from main. The menu labels are in
the Openbox configuration and are not translated.

Electron keeps its own `DISPLAY`: the built-in browser draws its tabs in the Marion Agent window,
and under Xvfb a hidden view gives no capture and no clicks, so Marion Agent cannot only hide its
window. On Linux, `agent-display.ts` sets `DISPLAY` to the agent display for the driver daemon, for
Sunshine, and in `agentEnvironment` for every agent process. The per-display overlays are Marion
Agent windows, so with an agent display they are not started: nothing draws the agent cursor or the
rim there. `capture_screen` and `list_capture_sources` use Electron's `desktopCapturer`, which sees
only the Marion Agent display, so with an agent display they are not available, and agents take
screenshots with the driver.

`marion.service` holds the Xvfb displays too, and a stop signals each process of the unit at the
same time. An Xvfb that stops first ends Marion Agent before it closes its database. So the unit's
`ExecStop` runs `marion-hosted-server --stop`: it sends `SIGTERM` to Marion Agent only, whose PID the
script writes to `$XDG_RUNTIME_DIR/marion.pid`, and waits for it. Then it waits at most 10 s for
the main process of the unit, so that `xvfb-run` completes its `xauth remove`. An `xauth` that the
stop signal ended left the `~/.Xauthority-c` lock, and each later start failed after 20 to 40 s.
The start also removes these lock files when no `xauth` of the user runs. The container does not
need this: tini signals only Marion Agent.

Because the driver draws no cursor, its motion styles do not apply. The renderer plays the driver's
`adaptive` style itself (`agent-cursor-motion.ts`, a port of the driver's `trajectory.rs`): a Fitts
min-jerk glide, or a wide swoop for a move over 900 points. The tap does not delay a request, so the
cursor shows where an action went, from 180 ms to about 1.1 s after the driver acts.

On macOS the daemon gets `CUA_DRIVER_KEEP_DISPLAY_AWAKE=0`, and Marion Agent keeps the display awake
itself. The tap starts before the daemon, and the daemon gets the variable only when the tap listens:
without the tap, provider calls go to the daemon directly and Marion Agent cannot see them, so the
driver's guard stays on. The driver's own guard holds `PreventUserIdleDisplaySleep` until 600 s after the last tool
call, and `end_session` counts as a call, so the display stayed on for up to 10 minutes after the
agent stopped, against the user's display sleep setting. The tap reports each provider tool call.
`ComputerUseDisplayAwake` (`computer-use-display-awake.ts`) then holds Electron's
`prevent-display-sleep` blocker, the same assertion, from each call. A `turn-completed` event
without `continues` releases it when no turn runs, so the hold stays between the turns of one task, and it is always released 600 s after the last call, as the driver's
guard was. A call outside a turn, such as background provider work, thus keeps the driver's hold
time, and the display never stays on longer than before. The guard exists because display sleep locks the
session, and a locked session gives Computer Use no windows and no input. Marion Agent's own
`list_windows` reads for the highlight go to the daemon socket, not to the tap, so they take no hold.

Every copy Marion Agent starts gets `CUA_DRIVER_RS_TELEMETRY_ENABLED=0` and
`CUA_DRIVER_RS_UPDATE_CHECK=0`. Marion Agent ships the driver, so its vendor analytics are not something
a user chose, and Marion Agent pins the version, so a release check could only offer an update Marion Agent
would refuse.

### Codex tool approvals

Codex saves an “Always allow” tool decision only when the MCP server is in a file-backed
configuration layer. A thread configuration alone does not satisfy this check. Before starting or
resuming a thread with Computer Use, Marion Agent registers `computer_use` in the Codex user
configuration through `config/batchWrite`. The new entry contains only a placeholder command
(`marion-mcp`) and `enabled = false`. The write uses the user layer's version, and an existing entry is left unchanged.
Marion Agent does not save the driver socket, environment, or credentials in that entry.

The thread configuration enables the running driver and supplies its current command, arguments,
and environment. It also carries the saved per-tool settings, including `set_value.approval_mode`.
Saved tool settings are also in the session fingerprint. When an approval changes, the next turn
replaces a loaded provider session that holds the old policy.
An agent with Full access does not ask: Marion Agent accepts each Computer Use tool consent once and
saves nothing, as it does for other MCP tools. A Workspace only or Ask first agent shows the card,
and Codex keeps "Always allow" per tool and per provider account.
When Computer Use is off for the agent or the driver is unavailable, the thread keeps the saved
entry disabled. A registration failure stops the thread with steps to repair the configuration or
turn off Computer Use. The application-access questions from the driver still use their existing
approval flow.

### Codex's own Computer Use

Codex loads its bundled Computer Use plugins by default (`computer-use@openai-bundled`, which starts
`node_repl` and `cua_node`, and `unified-computer-use@openai-bundled`). A session without Computer
Use sets `plugins.<id>.enabled = false` for both in the thread configuration: an agent with the
setting off, or a task thread beside the agent's own chat. Routine and channel threads keep the
agent's setting. The thread value wins over the
user's own Codex file. Codex (0.160 to 0.170) does not read `features.computer_use`, so Marion Agent does not use it.
A loaded session keeps the plugins of its start, so the session fingerprint has a value for a
session without Computer Use. The next turn replaces a session from before, and a session whose
setting changed, with the usual handoff.

Every Codex session also sets `plugins.<id>.enabled = false` for Codex's bundled browser plugins
(`browser`, `chrome`, `chrome-dev` and `chrome-internal`, all `@openai-bundled`). These plugins need a
browser access host that only the ChatGPT desktop app gives to the sessions that it starts. In an
Marion Agent session, each call fails with "The browser access host is unavailable" (openai/codex#57641).
Agents use the Marion Agent browser, or the user's Chrome through the Marion Agent extension. The value does
not change, so it is not in the session fingerprint: a resumed session gets it, and no session is
replaced.

## Linux computers

An agent can have its own Linux computer: a Debian desktop (XFCE, Chromium, TigerVNC as the X
server, xdotool, ImageMagick) in a Docker container on the Mac. It is off by default. The owner turns
it on per agent in the agent settings; the choice is in `marion-linux-computers-v1.json` in the
profile folder, not in the database. The image comes from `desktop/` (shipped as an extra resource),
is named by `LINUX_COMPUTER_IMAGE`, and is built only when the owner clicks Build in Settings > Linux
computers. CI never builds or pulls it.

| Part | File |
| --- | --- |
| Rules: names, `docker run` arguments, inputs, shell approval | `src/backend/linux-computer/computer-rules.ts` |
| `ComputerRuntime` service (Effect `Context.Service`) | `src/backend/linux-computer/computer-runtime.ts` |
| Docker CLI adapter and Docker implementation | `src/backend/linux-computer/docker-cli.ts`, `docker-runtime.ts` |
| Fake implementation for tests | `src/backend/linux-computer/fake-computer-runtime.ts` |
| Idle decisions | `src/backend/linux-computer/idle-hibernation.ts` |
| Agent tools | `src/backend/agent/linux-computer-tools.ts` |
| Settings, viewer, hibernation timer, quit | `src/main/linux-computer-service.ts` |

Limits that each computer has:

- The container `marion-agent-<agentId>` uses its own bridge network and its own named volume at
  `/workspace`. The only host mount is `<agent workspace>/Linux computer share` at `/share`.
- `--cap-drop=ALL`, `no-new-privileges`, 2 CPUs, 2 GB memory without swap, 384 processes, a 256 MB
  `/tmp`. No privileged mode, no published port, no Docker socket.
- The Docker CLI runs with an allowlist environment (`PATH`, `HOME` and `DOCKER_*`). No key of the
  Mac reaches the CLI or the container. `docker run` passes no `--env`.
- The X server listens only inside the container. The viewer takes a JPEG screenshot each second
  through `docker exec` while it is open, so no VNC port or relay exists. Owner control is refused
  unless the viewer received a frame in the last 5 seconds.
- `computer_shell` commands go through `commandReason` in `owner-approval-rules.ts` with
  `/workspace`, `/tmp` and the home folder as the workspace roots. A push, deploy, send, payment or
  deletion outside those roots (also in `/share`) needs the owner's approval card each time.

Life cycle: a tool call starts the computer. A sweep each minute stops a computer 20 minutes after
its last tool call or owner control, unless the agent has "Always on" or a tool call still runs.
Teardown stops all containers with the label `marion-agent.computer=1` (`docker stop --time 5`).
When an agent is deleted, its container and network go; its volume stays and shows in Settings as a
disk of a deleted agent until the owner deletes it after a confirmation.

The feature is local only: it needs the Docker engine of the computer that runs Marion Agent.

### Teach a task on a Linux computer

When the owner has control of the viewer, `LinuxTaskTeach` in the viewer can start a recording.
`LinuxComputerService.control` sends each owner input to `observeControl`, and
`LinuxTeachObserver` (`src/backend/task-teach/teach-observers.ts`) makes steps from it: a click at a
point, a scroll, typing at the last click point (as a `{{field_name}}` input, never the text), named
keys and shortcuts. The recording needs an open viewer. Before each recorded click,
`teachLinuxProbe` (`teach-linux-probe.ts`) runs one shell command in the computer: it reads the class
(or else the title) of the active window and makes a 64-bit average hash of a 48 by 48 pixel area
round the point (scaled to 8 by 8 grey pixels). Only the hash is kept, never the picture, so nothing
readable stays. The replay does the same probe before the press. A different window, or a hash
that differs in more than 10 bits, goes to the agent step with the screen. A Linux click and an Enter
have no readable name, so they ask the owner first. The sheet shows "Ask before each step on this
computer", on by default. Linux has no `open` step.

### Teach a task on the Mac

The cua-driver (0.52.9) cannot see what the owner does, so a small Swift helper does it:
`native/teach-monitor/main.swift`. `bun run prepare:teach-monitor` compiles it with `swiftc` into
`build/teach-monitor/darwin/<arch>/marion-teach-monitor`. `bun run dev` builds it, and `package` and
`dist:mac` build it before `electron-builder`, which copies it to
`Contents/Resources/teach-monitor` and signs it with the app. `scripts/verify-macos-package.ts`
checks that the helper is in the app, can run, has the architecture of the app, has the signature
team of the app, and answers `--self-test`.

A Mac recording starts only when Computer Use is on for the agent. The helper runs only while a
Mac recording is on. `macTeachMonitor`
(`src/backend/task-teach/teach-mac-monitor.ts`) starts it after
`isTrustedAccessibilityClient(false)` says yes; when Accessibility is missing, it opens the
existing permission help and does not start. The helper stops when its standard input closes or its
parent process ends. It has no Dock icon and takes no focus. It uses listen-only global event
monitors. It writes one JSON line for each event:

- a left click: the app, the window title, the Accessibility role and name of the control under the
  pointer, and its frame;
- a scroll, and a switch to another app;
- a named key, or a shortcut with Command or Control (the key name only); F1 to F12 also in a field;
- "text was typed in this field", with the Accessibility label and role of the field.

It never sends typed characters and never reads the value of a control. A key with Option, or with
Option and Shift, and no Command or Control types a character on many keyboards (Option+L is "@"
on a German keyboard), so it counts as typing: in a field it is part of the typed text, and outside
a field it gives a step that cannot be repeated. In a field, the keys that edit the text (Backspace,
Delete, the arrows, Home, End, Page Up, Page Down), also with a modifier, are part of the typing.
The browser applies the same rules (`teachKeyAction`, `teach-keys.ts`), and treats Control+Alt with
a character as AltGr typing. In a secure field (or when secure input is on) the helper sends only
that a secret was typed. Marion Agent's own windows (the parent process, and the bundle ids that
start with `app.marion.`, `com.marion.` or `ai.marion.`) give nothing at all, so a visit to press
Pause or Stop leaves no trace. Password managers send only "hidden", which becomes a `gap` step.

The replay uses the cua-driver through `cuaMacTeachPort`. It refuses a task with Mac steps when
Computer Use is off for the agent, and the run says so. The actions go through the action tap of
the driver, like the actions of an agent, on their own connection with the session `marion-teach`
and a 30 second limit, so the highlight connection is never dropped. Marion Agent never answers an
access question of the driver for the owner.

- The app and window of each step come from the recorded steps before it (the last `app` step or
  the last target with an app), not from an earlier request. With no app, the step fails and
  nothing is pressed.
- `list_windows` filters by app, but the filter also matches part of a name. So each window must
  have an `app_name` equal to the recorded app; a window with no name or another name is no match.
  When the step has a window title, the title must match too. More than one window goes to the
  agent step.
- `get_window_state` with a query finds the one element with the recorded label. `click`,
  `type_text`, `press_key`, `hotkey` and `scroll` act on it with the `pid` and `window_id` of that
  window.
- `type_text` inserts the text at the selection, so a field must be empty (its `value` is the
  empty text). A field with text, or one whose `value` is not given, goes to the agent step.
- An answer with `isError`, or with the effect `refused` or `suspected_noop`, fails the step. A
  press with no answer in time has an unknown result: the step fails and is never sent again.

The identity check and the approvals are the same as in the browser. More than one match, or
another name, goes to the agent step. The field names `pid`, `window_id`, `app_name` and `title` of
`list_windows` are the ones that `computer-use-target-window.ts` already reads; the arguments of
the other tools and the `value` of an element come from the tool descriptions of cua-driver 0.52.9.
No test checks the answers of a live driver.

`bun run test:teach-monitor` compiles the helper into a temporary folder and runs `--self-test`,
which encodes made-up events and never starts a monitor. The unit tests and `test:teach-task` use a
fake helper and a fake driver. `cua-driver-daemon-client.test.ts` sends the replay through a real
action tap to a fake driver socket.

Manual check on an installed app (never in a test run):

1. Allow Accessibility for Marion Agent in System Settings, and turn on Computer Use for the agent.
2. Open the browser, choose `+` > Teach a task, then "Record in Mac apps".
3. In Notes, press "New note", type a title, press Command+S, then open a password manager.
4. Go back to Marion Agent and press Stop. The sheet shows a step for the note, a `{{title}}` input
   with no text, a Command+S key step and one step that cannot be repeated (the password manager),
   and no step for Marion Agent. Delete that step and save.
5. Run the task. The note button is pressed through Computer Use. Rename the button's app window
   or close Notes: the run goes to one agent step.
6. Search the Marion Agent data folder for the title that you typed. It is not there.

`bun run test:linux-computer` (`scripts/linux-computer-e2e.ts`) starts a computer from the image,
runs `echo ok`, takes a screenshot, checks the approval card, hibernates, wakes and stops it. It
skips with a message when Docker or the image is missing; `--build` builds the image first.

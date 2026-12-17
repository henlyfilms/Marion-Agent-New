# Marion Code on the iPhone

A paired iPhone opens Marion Code from the same Code entry as the Mac. The phone sees the Builder
threads with live updates, writes and steers, answers questions, approves or refuses, stops a run,
sees diffs, and goes back with "Back to Marion Agent". The Mac keeps every credential of Marion Code.

## Parts

- `src/main/phone-access/phone-code-proxy.ts`: a second local server on `127.0.0.1` that forwards
  HTTP and WebSocket traffic from the phone to the local Marion Code server.
- `src/main/phone-access/phone-code-policy.ts`: the request target rules, the route allow-list and
  the RPC actions that the phone may not start.
- `src/main/phone-access/phone-code-origins.ts`: the map between the phone app origin and the Marion
  Code origin.
- `src/main/phone-access/phone-code-channels.ts`: the phone versions of `marion-code:get-status`,
  `ensure-started`, `restart` and `pick-folder`. They give the proxy origin, never the token.
- `src/main/phone-access/phone-access.ts`: the `marionCode` and `marionCodeTerminal` settings, and
  Tailscale Serve for both ports.
- `marion-code/apps/web/src/lib/marionAgentHostBridge.ts`: accepts the phone app as host only on the
  same Tailscale name, over HTTPS, on another port.

## Origin separation

Marion Code gets its own HTTPS port on the tailnet name, so it is its own origin:

| | Phone app | Marion Code proxy |
| --- | --- | --- |
| Installed app, local | `127.0.0.1:8791` | `127.0.0.1:8792` |
| Installed app, tailnet | `https://<mac>.ts.net:10443` | `https://<mac>.ts.net:10445` |
| Development | random local port, `:10444` | random local port, `:10446` |

A script in Marion Code cannot read the phone app page, its storage or its socket, and the phone
app page cannot read Marion Code. The phone app CSP adds the exact Marion Code origin to
`frame-src` on the app page only. Other pages of the phone app keep their CSP. The proxy sends
`frame-ancestors <exact phone app origin>`, so no other page can frame Marion Code. Both sides of
`postMessage` check the exact origin of the other side.

Cookies are per host name, not per port, so the `marion_phone` cookie also goes to the Marion Code
port. The proxy uses that cookie to check the pairing and removes it before it forwards a request.
This is why the proxy needs no second ticket: the pairing cookie is `HttpOnly` and `SameSite=Lax`,
and the proxy also requires the exact own Origin on each upgrade and each change.

## Threat model

Attackers that the design stops:

1. **Another device on the tailnet, or a phone that is not paired.** Every HTTP request and every
   WebSocket upgrade must carry a pairing cookie that matches the current pairing key. Each message
   on an open socket checks it again. "Unpair all" makes a new key and closes every open proxy socket
   at once (close code 4001).
2. **A web page that the owner opens on the paired phone (CSRF, CSWSH).** Upgrades and requests
   that change data need an Origin that is exactly the Marion Code origin. A missing Origin, `null`,
   the phone app origin or any other origin gets 403. A cross-site `Sec-Fetch-Site` gets 403.
3. **DNS rebinding.** The Host (or `X-Forwarded-Host` from Tailscale Serve) must be exactly the
   tailnet name with the Marion Code port, or the loopback address of the proxy. Any other name or
   port gets 403.
4. **Open proxy and path tricks.** The target is fixed to the local Marion Code server. The proxy
   refuses absolute-form targets, `CONNECT`, `*`, `//`, `.` and `..` segments (raw or encoded),
   encoded `/`, `\`, `.` or NUL, control characters and targets over 8 KB. Server-only routes
   (`/api/auth/*` other than the session check and the socket ticket, `/oauth`, `/mcp`, and every
   other `/api` route that is not on the allow-list) get 404.
5. **Credential theft.** The Marion Code token and its cookie stay on the Mac. The proxy adds the
   cookie to the upstream request and removes `Set-Cookie`, absolute `Location` headers and the
   upstream CSP from every answer. The phone status channels give only the proxy origin. The proxy
   sends hop-by-hop headers, `Forwarded`, `X-Forwarded-*`, `Tailscale-*` and the phone cookies to
   nobody.

Limits: 64 MB a request body or socket frame, 24 open sockets, 128 open requests, 20 s for request
headers, 10 minutes for a request, 10 minutes of upstream silence, 15 s for a socket handshake, a
ping each 30 s, and back-pressure at 8 MB of unsent data.

## Features on the phone

| Feature | On the phone |
| --- | --- |
| Threads, live updates, send, steer, stop, approve, refuse, questions, diffs | On |
| Terminal | Off. It is a remote shell. The owner can turn it on in Settings > Phone. |
| Native folder picker | Not shown. It is a dialog on the Mac. |
| Open in an editor, file manager or other Mac app | Refused by the proxy (`shell.*`). |
| Device tools, preview window, provider sign-in or install, MCP sign-in, Mac update, peer pairing, guest share | Refused by the proxy. |
| Links to web pages | Open in a new Safari tab. |

Approvals use the same rules as on the Mac. The proxy never answers an approval itself.

## Off state

When phone access is off, the proxy does not listen. When Marion Code for the iPhone is off
(Settings > Phone), every proxy request gets 404, the phone shows "Marion Code is off for the
iPhone", and nothing starts Marion Code. When the owner turns it off, open proxy sockets close.

## Proof

`bun run test:phone-marion-code` (`scripts/phone-marion-code-e2e.ts`) runs the built app with a fake
Tailscale, a fake Codex in a temporary home, the real Marion Code server and a real WebKit phone. It
writes `.marion-build/phone-marion-code-e2e/report.json` and screenshots in
`.marion-build/dev-automation/phonecode/`. Each refusal has a control request that passes with the
right cookie, Origin or Host. Unit tests are in `src/main/phone-access/phone-code-proxy.test.ts`. A
Test Room room runs it with `room.script("phone-marion-code-e2e", { report: ".marion-build/phone-marion-code-e2e/report.json" })`.

Only a real iPhone can prove that Tailscale Serve sends the Host and `X-Forwarded-Host` that the
proxy expects, that Safari sends the pairing cookie to the second port, and how the keyboard and safe
areas look on a real screen.

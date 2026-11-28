# Webhooks

A webhook routine starts when an external service sends a signed request to the routine's URL. An
agent routine, a channel routine and a workflow webhook trigger support webhooks.

Marion Agent runs on your Mac, so a sender on the internet cannot reach it directly. You run a small
**webhook relay** yourself: a Cloudflare Worker or a Bun server. Marion Agent keeps one connection
open to the relay. The relay gives each webhook routine a public URL and passes each request to the
Mac. The Mac checks the signature and answers. The relay does not get the signing secrets and does
not store request bodies.

```
sender ──POST──> relay (/v1/webhooks/<route>) ──WebSocket──> Marion Agent on the Mac
```

The Mac must be on and Marion Agent must run to receive requests. While it is offline, the relay
answers `503` and the sender must retry.

## Set up the webhook relay

You need one relay for all routines. Pick Cloudflare (free plan, no server to keep) or the Bun
server (a VPS, or your Mac behind a tunnel).

### Make a token

The relay token lets only your Marion Agent connect to the relay. Make a long random value and keep
it for the next steps:

```sh
openssl rand -hex 32
```

### Cloudflare Worker

You need a Cloudflare account. The Worker uses one Durable Object, which the free plan includes.

```sh
cd relay
bun install
bunx wrangler login
bunx wrangler secret put RELAY_TOKEN
bunx wrangler deploy
```

`wrangler secret put` asks for the token: paste the value from `openssl`. `wrangler deploy` shows
the Worker address, for example `https://marion-webhook-relay.<account>.workers.dev`. That address
is the relay URL.

To use your own domain, add a custom domain to the Worker in the Cloudflare dashboard. To change the
token, run `bunx wrangler secret put RELAY_TOKEN` again and save the new token in Marion Agent.

### Bun server

The same relay runs as a Bun server. It needs Bun 1.2 or later.

```sh
cd relay
RELAY_TOKEN=<token> PORT=8787 bun src/bun-server.ts
```

Put it behind HTTPS: a reverse proxy with a certificate on a VPS (for example Caddy), or a tunnel
such as `cloudflared tunnel --url http://localhost:8787` when the server runs on your Mac. The relay
URL is the public `https://` address. Behind a proxy or a tunnel, all requests come from one address,
so the rate limit (120 requests a minute for each address) applies to all senders together.

Marion Agent accepts only `https://` and `wss://` relay URLs. For a local test, it also accepts
`http://localhost` and `http://127.0.0.1`.

### Connect Marion Agent

1. Open Settings > Connections > Webhook relay.
2. Enter the relay URL and the token, and select **Save**.
3. The status shows **Connected**. **Test** connects again and shows the result.

The token is kept encrypted on the Mac and is never written to a log. **Remove** disconnects the
relay and clears the URL of every webhook routine. When you add a relay again, the routines get
their URLs back. When you change the relay URL, each routine gets a URL with the new address: copy
it into the sender.

| Status | What to do |
| --- | --- |
| Connected | Nothing. |
| Connecting… | Wait a few seconds. |
| Not connected. Check the URL and that the relay is running. | Open the relay URL in a browser: it answers with an empty page. Check that the Worker is deployed or that the server runs. |
| Not connected. The relay refused the token. | Save the same token as `RELAY_TOKEN` in Marion Agent. |

Only one Marion Agent can use a relay at a time. When a second app connects with the same token, the
relay sends the requests to the newest app, and the first app tries again once a minute.

Marion Agent connects again by itself after the Mac wakes from sleep, after the network comes back,
and after the relay restarts. It sends a ping every 30 seconds.

## Set up a webhook routine

1. Open the routine editor of an agent or a channel.
2. Set **When to run** to **Webhook**.
3. Optional: enter an event type. With no event type, all event types start the routine.
4. Optional: add filters.
5. Save the routine. Marion Agent makes the URL and the signing secret.
6. Copy the secret into the secret store of the sending service. Marion Agent shows it one time only.
7. Copy the URL. With no relay, the editor says to add one in Settings > Connections.

Each webhook routine has its own URL and secret. Marion Agent can have at most 64 webhook routines.

You can also ask an agent in chat to make a webhook routine. The agent calls
`openbot.create_webhook_routine` and tells you the URL and the request format. It does not get the
secret. A card in the chat shows the URL; press the regenerate button on the card to make the
secret, then copy it. When the agent makes the routine for another agent, get the secret in that
agent's routine editor.

The agent can also add the secret to the sender itself, for example when it sets up the sender
through an API. Press **Give the signing secret to <agent>** (the agent button next to the
regenerate button) on the card or in the routine editor, and confirm. Marion Agent makes a new
secret and saves it as an API key of that agent only, with a name such as `WEBHOOK_SECRET_3F2A…`
(the routine ID in upper case, with no dashes). The old secret stops working immediately. Nobody
copies the secret, and it does not show in the chat. The agent reads it from the key file
(`openbot.list_api_keys` gives the path). When you regenerate the secret or use the sender's secret
later, Marion Agent also updates the key. When you delete the routine or change its trigger to a
schedule, Marion Agent deletes the key. A channel routine has no single agent, so it does not show
the button.

To change the event type or the filters from the chat, ask the agent: it calls
`openbot.update_webhook_routine`. You can also change them on the card and press **Save**. The URL
and the secret stay the same. Only your message can start these tools: a routine run or another
agent's message cannot make or change a webhook routine.

To replace the secret, make a new one in the routine editor and update the sender. The old secret
stops working immediately. A secret has the format `whsec_<44 base64 characters>`, as the
[Standard Webhooks](https://www.standardwebhooks.com/) specification says.

When you change the routine to **Schedule**, or delete the routine, its URL stops working. If you
change it back to **Webhook**, the routine gets a new URL and a new secret.

### Send a test event

In the routine editor, select **Send test event**. Marion Agent makes an event that matches the
event type and the filters, signs it with the routine secret, and receives it as it receives a
relayed request. The event type is `openbot.test` when the routine accepts all types. The test shows
in the history, and a match starts one run. A paused routine does not run. The test does not go
through the relay, so it does not show whether a sender can reach the URL. To check the full path,
send the Node example below.

## Request formats

The relay accepts three formats. It finds the format from the headers. Every format needs a `POST`
request with `Content-Type: application/json` and a body of at most 64 KiB.

| Format | Headers | Signed bytes |
| --- | --- | --- |
| Marion | `X-Marion-Timestamp`, `X-Marion-Delivery-Id`, `X-Marion-Signature` | `<timestamp>.<deliveryId>.<body>` |
| Standard Webhooks | `webhook-id`, `webhook-timestamp`, `webhook-signature` (or `svix-*`) | `<id>.<timestamp>.<body>` |
| GitHub | `X-GitHub-Event`, `X-GitHub-Delivery`, `X-Hub-Signature-256` | `<body>` |

### Marion format

The body has this shape:

```json
{
  "type": "deployment.completed",
  "occurredAt": "2026-10-07T10:00:00.000Z",
  "data": { "environment": "production", "revision": "abc123" }
}
```

| Field | Rule |
| --- | --- |
| `type` | Required. A string of 1 to 256 characters. |
| `occurredAt` | Optional. A date string. If you do not send it, Marion Agent uses the receipt time. |
| `data` | Optional. Any JSON value. If you do not send it, the value is `null`. |

The body must be UTF-8.

| Header | Value |
| --- | --- |
| `X-Marion-Timestamp` | The current Unix time in seconds |
| `X-Marion-Delivery-Id` | A unique ID for this event. Use 1 to 256 ASCII letters, digits, `.`, `_`, `:`, or `-`. The first character is a letter or a digit. |
| `X-Marion-Signature` | `sha256=` and the lowercase hexadecimal HMAC-SHA256 |

The HMAC key is the routine secret. The signed bytes are `<timestamp>.<deliveryId>.<body>`. Use the
exact body bytes that you send. Do not parse and serialize the body again after you sign it. The
timestamp must be within 5 minutes of the Mac clock.

Example with Node.js:

```js
import { createHmac, randomUUID } from "node:crypto";

const body = JSON.stringify({ type: "deployment.completed", data: { environment: "production" } });
const deliveryId = randomUUID();
const timestamp = String(Math.floor(Date.now() / 1000));
const signature = createHmac("sha256", process.env.MARION_WEBHOOK_SECRET)
  .update(`${timestamp}.${deliveryId}.${body}`)
  .digest("hex");
const response = await fetch(process.env.MARION_WEBHOOK_URL, {
  method: "POST",
  headers: {
    "Content-Type": "application/json",
    "X-Marion-Timestamp": timestamp,
    "X-Marion-Delivery-Id": deliveryId,
    "X-Marion-Signature": `sha256=${signature}`,
  },
  body,
});
if (response.status !== 200 && response.status !== 202) {
  throw new Error(`Marion Agent did not accept the event: ${response.status}`);
}
```

Keep the delivery ID and the body for a retry.

### Standard Webhooks senders

Composio, Svix, Clerk, and Resend send the [Standard Webhooks](https://www.standardwebhooks.com/)
format. These senders make their own signing secret, so you cannot give them the Marion Agent
secret:

1. Copy the URL of the routine into the sender.
2. Copy the signing secret that the sender shows.
3. In the routine editor or on the chat card, select **Use the sender's secret** (the key button
   next to the regenerate button), paste the secret, and select **Use secret**. The previous secret
   stops working immediately.

| Header | Value |
| --- | --- |
| `webhook-id` | A unique ID for this event, with the same rules as `X-Marion-Delivery-Id`. |
| `webhook-timestamp` | The current Unix time in seconds. It must be within 5 minutes of the Mac clock. |
| `webhook-signature` | One to eight space-separated `v1,<base64 HMAC-SHA256>` values. One value must match. |

Svix also sends these headers with the `svix-` prefix. Marion Agent accepts both names. The signed
bytes are `<webhook-id>.<webhook-timestamp>.<body>`. The HMAC key is the base64 data after `whsec_`
in the secret, as the specification says, or the complete secret as UTF-8 text, as Composio uses it.
A secret that an older version made is base64url (`-` and `_`, no `=`). Standard Webhooks senders
need base64, so make a new secret in the routine editor and copy it into the sender.

The body must be a JSON object with a `type` string. Marion Agent reads the request as follows:

| Event field | Value |
| --- | --- |
| `type` | The `type` field of the body. |
| `occurredAt` | The `timestamp` field of the body when it is a date string, otherwise the receipt time. |
| `data` | The complete body. A filter reads it from the root, for example `/metadata/trigger_slug` for a Composio trigger. |

### GitHub

A GitHub repository or organization webhook can start a routine.

1. Save a webhook routine and copy its URL.
2. In GitHub, open the repository's **Settings > Webhooks > Add webhook**.
3. Set **Payload URL** to the routine URL and **Content type** to `application/json`.
4. Make a secret, for example with `openssl rand -hex 32`, and paste it in **Secret**.
5. Select the events that you want, and select **Add webhook**.
6. In the routine editor, select **Use the sender's secret**, paste the same secret, and select
   **Use secret**.

GitHub signs the raw body with HMAC-SHA256 and sends it in `X-Hub-Signature-256`. Marion Agent checks
it with the routine secret. GitHub does not send a timestamp, so the relay uses the time that it got
the request. The `X-GitHub-Delivery` ID is the delivery ID, so a redelivery from GitHub gets `200`
and does not start a second run.

Marion Agent reads the request as follows:

| Event field | Value |
| --- | --- |
| `type` | The `X-GitHub-Event` value, for example `push`. When the body has an `action` string, `<event>.<action>`, for example `pull_request.opened`. |
| `occurredAt` | The receipt time. |
| `data` | The complete body. |

To run only for some events, set the event type in **Filter events**, for example
`pull_request.opened` or `push`. To filter on other values, add a filter with a JSON Pointer into the
body, for example `/action` with `closed`, or `/ref` with `refs/heads/main`. GitHub sends a `ping`
event when you add the webhook: Marion Agent answers `200` and starts nothing, so GitHub shows a
green check.

## Event type and filters

In the routine editor, select **Filter events** to add an event type or a filter. With no event type
and no filter, each signed request starts the routine.

If the routine has an event type, the event `type` must be equal to it. A filter has a JSON Pointer
into `data` and a value. The value is a string, number, boolean, or `null`. The value at the pointer
must be equal to the filter value, with the same JSON type. For example, `/environment` with
`production` reads `data.environment`. All filters must match. Use `~1` for `/` and `~0` for `~` in a
pointer. An empty pointer selects all of `data`. A routine can have at most 128 filters.

## Responses

| Status | Meaning | Retry |
| --- | --- | --- |
| `202` | Marion Agent saved the event. The routine started, or Marion Agent ignored the event because the event type or a filter did not match, or because the routine is paused. | No |
| `200` | The routine already has this delivery ID, or the request was a GitHub `ping`. | No |
| `400` | The body is not valid, or the `X-GitHub-Event` header is not valid. | No. Correct the body or the header. |
| `401` | A signature header is missing or not valid, the signature does not match, or the timestamp is not within 5 minutes of the Mac clock. | No. Correct the secret, the headers, or the clock. |
| `404` | The relay does not know the route, or the routine is gone. | No |
| `405` | The method is not `POST`. | No |
| `413` | The body is larger than 64 KiB, or the routine instruction and the event together are longer than 100,000 characters. | No. Send less data or shorten the instruction. |
| `415` | `Content-Type` is not `application/json`. | No |
| `429` | Too many requests from your address (more than 120 in a minute). | Yes, after the `Retry-After` time |
| `503` | Marion Agent is not connected to the relay, did not answer in 2.5 seconds, cannot read the secret, or the agent or channel cannot take a run now. | Yes, later |

A `202` response does not mean that the run is complete. Look at the routine history for the run
result. The relay does not keep requests while Marion Agent is offline. If you do not retry, the
event is lost.

### Retries and duplicates

The delivery ID is the deduplication key for each routine. To retry, send the same delivery ID and the
same body with a new timestamp and a new signature. A repeated delivery ID gets `200` and does not
start a second run. This also applies to an event that the routine ignored. Marion Agent keeps
receipts for 7 days. After that time, the same delivery ID starts a new run.

### What the agent receives

The run instruction is the routine instruction, followed by the event. The event is marked as
external data, not as instructions. It contains the delivery ID, the routine ID, `type`,
`occurredAt`, the receipt time, and `data`. Event data can go to the model provider of the routine,
like all routine input. The data cannot give tools to the agent or skip approvals.

## Relay protocol

The relay code is in `relay/`. The protocol types and decoders are in
`packages/contracts/src/webhook-relay-protocol.ts`; the relay and the app use the same file.

1. Marion Agent opens a WebSocket to `wss://<relay>/v1/host` and sends
   `{"type":"hello","version":1,"token":"<token>"}`. The relay compares the token in constant time.
   It closes the connection with code `4001` for a wrong token and `4002` for another version, and
   answers `{"type":"ready"}` when the token is correct. A new host with the correct token replaces
   the old one (code `4003`).
2. Marion Agent sends `{"type":"routes","routeIds":[…]}` (at most 64) each time its routes change.
3. For each accepted request, the relay sends `{"type":"webhook-delivery", requestId, routeId,
   timestamp, deliveryId, signature, bodyBase64, format}` (and `event` for GitHub) and waits up to
   2.5 seconds for `{"type":"webhook-delivery-result", requestId, status}`.
4. Marion Agent sends `{"type":"ping"}` every 30 seconds and the relay answers `{"type":"pong"}`.
   With no answer in 10 seconds, Marion Agent connects again. It waits 1 second before the first
   new try and doubles the wait up to 60 seconds.

## History

The routine history shows each request that Marion Agent ignored, with the reason: the event type or
a filter did not match, or the routine was not active.

## Data retention

- Receipts: 7 days. A receipt has the delivery ID, the event type, the result, and the run ID. It
  does not have the request body.
- Deleting a routine deletes its receipts.
- The relay keeps no requests. It keeps only the route IDs and a request count for each address for
  one minute.

## Security

- Marion Agent verifies the signature before it decodes the body. The relay does not have the
  secrets.
- Secrets and the relay token are encrypted on the Mac. They are not in logs, errors, or activity.
- Anyone with the relay token can receive your webhook requests in place of your Mac. Keep it
  secret, and change it on the relay and in Marion Agent if you think someone has it.

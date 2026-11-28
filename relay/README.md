# Marion Agent webhook relay

A small relay that you run yourself. It gives the webhook routines of Marion Agent public URLs and
passes each signed request to the app on your Mac over one WebSocket. It does not get the signing
secrets and does not store request bodies.

The full steps, the request formats and the protocol are in [docs/webhooks.md](../docs/webhooks.md).

## Cloudflare Worker

```sh
cd relay
bun install
bunx wrangler login
bunx wrangler secret put RELAY_TOKEN
bunx wrangler deploy
```

Make the token with `openssl rand -hex 32`. The Worker address that `wrangler deploy` shows is the
relay URL. Add the URL and the token in Marion Agent: Settings > Connections > Webhook relay.

## Bun server

```sh
cd relay
RELAY_TOKEN=<token> PORT=8787 bun src/bun-server.ts
```

Put it behind HTTPS (a reverse proxy, or a tunnel such as `cloudflared`).

## Files

| File | Purpose |
| --- | --- |
| `src/relay-core.ts` | The relay. It uses only standard `Request`, `Response` and `crypto.subtle` APIs. |
| `src/worker.ts` | The Cloudflare Worker and its Durable Object, which holds the WebSocket of the app. |
| `src/bun-server.ts` | The same relay as a Bun server. |
| `../packages/contracts/src/webhook-relay-protocol.ts` | The message types and decoders that the relay and the app share. |

`bun run typecheck` checks both entries.

## License

The relay is part of Marion Agent and uses the license of the repository: PolyForm Noncommercial
1.0.0 (see [LICENSE](../LICENSE)).

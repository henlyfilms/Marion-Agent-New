import { loopbackCallback } from "@openbot/contracts/ipc";
import { registerSecretValue } from "@openbot/logging";
import { Duration, Effect } from "effect";

const REPLAY_TIMEOUT = Duration.seconds(10);
const SUCCESS_PAGE_TIMEOUT = Duration.seconds(3);

export const replaySignInCallback = Effect.fn("SignInRelayHost.replay")(function* (
  query: URLSearchParams,
  pageUrl: string,
) {
  if (!loopbackCallback(pageUrl)) return false;
  const code = query.get("code");
  if (code) registerSecretValue(code);
  const address = new URL(new URL(pageUrl).searchParams.get("redirect_uri") ?? "");
  address.search = query.toString();
  address.hash = "";
  const answer = yield* load(address, REPLAY_TIMEOUT);
  if (!answer?.delivered) return false;
  if (answer.next?.origin === address.origin) {
    const token = answer.next.searchParams.get("id_token");
    if (token) registerSecretValue(token);
    yield* load(answer.next, SUCCESS_PAGE_TIMEOUT);
  }
  return true;
});

const load = (address: URL, timeout: Duration.Duration) =>
  Effect.tryPromise(async (signal) => {
    const response = await fetch(address, { redirect: "manual", signal });
    await response.body?.cancel();
    const location = response.status >= 300 && response.status < 400 ? response.headers.get("location") : null;
    return { delivered: response.status < 400, next: location ? URL.parse(location, address) : null };
  }).pipe(
    Effect.timeout(timeout),
    Effect.orElseSucceed(() => null),
  );

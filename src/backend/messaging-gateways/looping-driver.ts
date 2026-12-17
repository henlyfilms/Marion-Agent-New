import type { GatewayErrorReason, GatewayPlatform } from "@marion/contracts/ipc";
import {
  type GatewayDriver,
  GatewayHttpError,
  type GatewayReplyPlace,
  type GatewaySendResult,
  type GatewaySink,
  type InboundMessage,
  reasonOf,
} from "./gateway-driver";
import { backoffDelay, GATEWAY_BACKOFF, type GatewayBackoff, type GatewayClock } from "./gateway-timing";

const STOPPING_REASONS: ReadonlySet<GatewayErrorReason> = new Set(["token", "intent", "conflict", "access", "mailbox"]);
const FATAL_WAIT_MS = 24 * 60 * 60_000;

export abstract class LoopingDriver implements GatewayDriver {
  abstract readonly platform: GatewayPlatform;
  protected readonly clock: GatewayClock;
  protected readonly backoff: GatewayBackoff;
  protected sink: GatewaySink | null = null;
  protected cursor: string | null = null;
  #controller: AbortController | null = null;
  #wake: AbortController | null = null;
  #running: Promise<void> | null = null;
  #failures = 0;

  constructor(clock: GatewayClock, backoff: GatewayBackoff = GATEWAY_BACKOFF) {
    this.clock = clock;
    this.backoff = backoff;
  }

  protected abstract session(signal: AbortSignal): Promise<void>;
  abstract send(place: GatewayReplyPlace, text: string): Promise<GatewaySendResult>;
  abstract test(): Promise<{ ok: true; accountName: string | null } | { ok: false; reason: GatewayErrorReason }>;

  protected onWake(): void {}
  protected onStop(): void {}

  protected get stopSignal(): AbortSignal {
    return this.#controller?.signal ?? AbortSignal.abort();
  }

  protected connected(): void {
    this.#failures = 0;
    this.sink?.state("connected", null);
  }

  protected async deliver(messages: readonly InboundMessage[], cursor: string | null) {
    const sink = this.sink;
    if (!sink) throw new GatewayHttpError("network");
    await sink.receive(messages, cursor);
    this.cursor = cursor;
  }

  start(sink: GatewaySink, cursor: string | null): void {
    if (this.#running) return;
    this.sink = sink;
    this.cursor = cursor;
    const controller = new AbortController();
    this.#controller = controller;
    sink.state("connecting", null);
    this.#running = this.#loop(controller.signal);
  }

  wake(): void {
    this.#failures = 0;
    this.#wake?.abort();
    this.onWake();
  }

  async stop(): Promise<void> {
    this.#controller?.abort();
    this.#wake?.abort();
    this.onStop();
    await this.#running;
    this.#running = null;
    this.#controller = null;
    this.sink = null;
  }

  async #loop(signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      try {
        await this.session(signal);
      } catch (error) {
        if (signal.aborted) break;
        const reason = reasonOf(error);
        if (STOPPING_REASONS.has(reason)) {
          this.sink?.state(reason === "access" ? "needs-access" : "error", reason);
          await this.#pause(FATAL_WAIT_MS, signal);
          if (!signal.aborted) this.sink?.state("connecting", null);
          continue;
        }
        const delay =
          error instanceof GatewayHttpError && error.retryAfterMs !== null
            ? error.retryAfterMs
            : backoffDelay(this.#failures, this.backoff, this.clock.random());
        this.#failures += 1;
        this.sink?.state("reconnecting", reason);
        await this.#pause(delay, signal);
      }
    }
  }

  async #pause(ms: number, signal: AbortSignal): Promise<void> {
    const wake = new AbortController();
    this.#wake = wake;
    await this.clock.sleep(ms, AbortSignal.any([signal, wake.signal]));
    if (this.#wake === wake) this.#wake = null;
  }
}

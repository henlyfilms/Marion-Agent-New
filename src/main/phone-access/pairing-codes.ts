import { randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import type { PhoneShortCode } from "@marion/contracts/ipc";
import { createMarionLogger } from "@marion/logging";

const logger = createMarionLogger("phone-pairing");

export const PAIRING_CODE_LIFETIME_MS = 10 * 60_000;
const SHORT_CODE_DIGITS = 8;
export const SHORT_CODE_TRY_LIMIT = 5;

const SHORT_CODE_PATTERN = new RegExp(`^\\d{${SHORT_CODE_DIGITS}}$`, "u");

export interface PairingCheck {
  matched: boolean;
  shortCodeChanged: boolean;
}

interface LinkCode {
  code: string;
  expiresAt: number;
}

interface ShortCode {
  code: string;
  expiresAt: number;
  wrongTries: number;
}

export interface PairingCodesOptions {
  now: () => number;
  digits?: () => string;
}

function equalText(left: string, right: string): boolean {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

function randomDigits(): string {
  return String(randomInt(0, 10 ** SHORT_CODE_DIGITS)).padStart(SHORT_CODE_DIGITS, "0");
}

export function shortCodeInput(input: string): string | null {
  const digits = input.trim().replace(/[\s-]/gu, "");
  return SHORT_CODE_PATTERN.test(digits) ? digits : null;
}

export class PairingCodes {
  readonly #now: () => number;
  readonly #digits: () => string;
  #link: LinkCode | null = null;
  #short: ShortCode | null = null;

  constructor(options: PairingCodesOptions) {
    this.#now = options.now;
    this.#digits = options.digits ?? randomDigits;
  }

  linkCode(): string {
    const now = this.#now();
    if (this.#link === null || this.#link.expiresAt - now < PAIRING_CODE_LIFETIME_MS / 2)
      this.#link = { code: randomBytes(18).toString("base64url"), expiresAt: now + PAIRING_CODE_LIFETIME_MS };
    return this.#link.code;
  }

  shortCode(): PhoneShortCode {
    const now = this.#now();
    if (this.#short === null || this.#short.expiresAt <= now) {
      let code = this.#digits();
      if (!SHORT_CODE_PATTERN.test(code)) throw new Error("The short pairing code must have 8 digits.");
      if (this.#short !== null && code === this.#short.code) code = this.#digits();
      this.#short = { code, expiresAt: now + PAIRING_CODE_LIFETIME_MS, wrongTries: 0 };
    }
    return { code: this.#short.code, expiresAt: this.#short.expiresAt };
  }

  check(input: string): PairingCheck {
    const digits = shortCodeInput(input);
    if (digits !== null) return this.#checkShort(digits);
    const link = this.#link;
    if (link === null || link.expiresAt <= this.#now() || !equalText(input.trim(), link.code))
      return { matched: false, shortCodeChanged: false };
    this.#link = null;
    return { matched: true, shortCodeChanged: false };
  }

  reset(): void {
    this.#link = null;
    this.#short = null;
  }

  #checkShort(digits: string): PairingCheck {
    const short = this.#short;
    if (short === null) return { matched: false, shortCodeChanged: false };
    if (short.expiresAt <= this.#now()) {
      this.#short = null;
      return { matched: false, shortCodeChanged: true };
    }
    if (equalText(digits, short.code)) {
      this.#short = null;
      return { matched: true, shortCodeChanged: true };
    }
    short.wrongTries += 1;
    if (short.wrongTries < SHORT_CODE_TRY_LIMIT) return { matched: false, shortCodeChanged: false };
    this.#short = null;
    logger.warn("The short pairing code was voided after too many wrong tries.", { tries: short.wrongTries });
    return { matched: false, shortCodeChanged: true };
  }
}

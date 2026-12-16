import { redactText } from "@marion/logging";

const CONTROL_CHARACTERS = /\p{Cc}+/gu;
const PLAIN_HEADER = /^[\x20-\x7e]*$/u;
const ENCODED_WORD_PREFIX = "=?UTF-8?B?";
const ENCODED_WORD_SUFFIX = "?=";
const ENCODED_WORD_LIMIT = 75;
const ENCODED_WORD_BYTES = Math.floor((ENCODED_WORD_LIMIT - ENCODED_WORD_PREFIX.length - 2) / 4) * 3;
const JSON_MARKS = /[{}"\\]+/gu;
const ANSWER_READ_BYTES = 2_048;
const ANSWER_TEXT_LIMIT = 200;
const SHORTEST_SECRET = 4;

function encodedWord(text: string): string {
  return `${ENCODED_WORD_PREFIX}${Buffer.from(text, "utf8").toString("base64")}${ENCODED_WORD_SUFFIX}`;
}

export function alertHeaderText(text: string): string {
  const flat = text.replace(CONTROL_CHARACTERS, " ").replace(/\s+/gu, " ").trim();
  if (PLAIN_HEADER.test(flat) && !flat.includes("=?")) return flat;
  const words: string[] = [];
  let part = "";
  for (const character of flat) {
    if (part !== "" && Buffer.byteLength(part + character, "utf8") > ENCODED_WORD_BYTES) {
      words.push(encodedWord(part));
      part = "";
    }
    part += character;
  }
  if (part !== "") words.push(encodedWord(part));
  return words.join(" ");
}

function plainText(text: string): string {
  return text.replace(JSON_MARKS, " ").replace(/\s+([,:])/gu, "$1");
}

async function readStart(response: Response): Promise<{ text: string; more: boolean }> {
  const reader = response.body?.getReader();
  if (!reader) return { text: "", more: false };
  const chunks: Uint8Array[] = [];
  let size = 0;
  let more = false;
  while (size <= ANSWER_READ_BYTES) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    size += value.byteLength;
  }
  if (size > ANSWER_READ_BYTES) {
    more = true;
    await reader.cancel();
  }
  return { text: Buffer.concat(chunks).subarray(0, ANSWER_READ_BYTES).toString("utf8"), more };
}

export async function refusedAnswerText(response: Response, secrets: readonly (string | null)[]): Promise<string> {
  try {
    const { text, more } = await readStart(response);
    const whole = more ? text.replace(/\S*$/u, "") : text;
    const hidden = secrets
      .filter((secret): secret is string => secret !== null && secret.length >= SHORTEST_SECRET)
      .sort((a, b) => b.length - a.length)
      .reduce((shown, secret) => shown.replaceAll(secret, "[redacted]"), whole);
    const safe = more ? redactText(plainText(hidden)) : plainText(redactText(hidden));
    return safe.replace(CONTROL_CHARACTERS, " ").replace(/\s+/gu, " ").trim().slice(0, ANSWER_TEXT_LIMIT);
  } catch {
    return "";
  }
}

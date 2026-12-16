import { createECDH, createHmac, createPrivateKey, randomBytes, sign } from "node:crypto";

const RECORD_SIZE = 4096;
const KEY_LENGTH = 16;
const NONCE_LENGTH = 12;
const TAG_LENGTH = 16;
const PUBLIC_KEY_LENGTH = 65;
const AUTH_SECRET_LENGTH = 16;
const LAST_RECORD_DELIMITER = 0x02;
const VAPID_LIFETIME_SECONDS = 12 * 60 * 60;
const MAX_PLAINTEXT_BYTES = RECORD_SIZE - TAG_LENGTH - 1 - 86;

export interface VapidKeys {
  publicKey: string;
  privateKey: string;
}

export interface WebPushTarget {
  endpoint: string;
  p256dh: string;
  auth: string;
}

export interface WebPushKeys {
  cek: Buffer;
  nonce: Buffer;
}

export interface WebPushEncryptionInput {
  plaintext: Buffer;
  userAgentPublicKey: Buffer;
  authSecret: Buffer;
  salt?: Buffer;
  applicationServerPrivateKey?: Buffer;
}

function base64UrlDecode(text: string): Buffer {
  return Buffer.from(text, "base64url");
}

export function generateVapidKeys(): VapidKeys {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  return {
    publicKey: ecdh.getPublicKey().toString("base64url"),
    privateKey: ecdh.getPrivateKey().toString("base64url"),
  };
}

export function isValidVapidKeys(keys: VapidKeys): boolean {
  try {
    const ecdh = createECDH("prime256v1");
    ecdh.setPrivateKey(base64UrlDecode(keys.privateKey));
    return ecdh.getPublicKey().toString("base64url") === keys.publicKey;
  } catch {
    return false;
  }
}

function hmac(key: Buffer, data: Buffer): Buffer {
  return createHmac("sha256", key).update(data).digest();
}

function expandOnce(prk: Buffer, info: Buffer, length: number): Buffer {
  return hmac(prk, Buffer.concat([info, Buffer.from([1])])).subarray(0, length);
}

export function deriveWebPushKeys(input: {
  ecdhSecret: Buffer;
  authSecret: Buffer;
  userAgentPublicKey: Buffer;
  applicationServerPublicKey: Buffer;
  salt: Buffer;
}): WebPushKeys {
  const prkKey = hmac(input.authSecret, input.ecdhSecret);
  const keyInfo = Buffer.concat([
    Buffer.from("WebPush: info\0", "latin1"),
    input.userAgentPublicKey,
    input.applicationServerPublicKey,
  ]);
  const ikm = expandOnce(prkKey, keyInfo, 32);
  const prk = hmac(input.salt, ikm);
  return {
    cek: expandOnce(prk, Buffer.from("Content-Encoding: aes128gcm\0", "latin1"), KEY_LENGTH),
    nonce: expandOnce(prk, Buffer.from("Content-Encoding: nonce\0", "latin1"), NONCE_LENGTH),
  };
}

class WebPushPayloadTooLarge extends Error {
  override readonly name = "WebPushPayloadTooLarge";
}

class WebPushSubscriptionInvalid extends Error {
  override readonly name = "WebPushSubscriptionInvalid";
}

export async function encryptWebPushPayload(input: WebPushEncryptionInput): Promise<Buffer> {
  if (input.plaintext.length > MAX_PLAINTEXT_BYTES) throw new WebPushPayloadTooLarge("The alert is too large.");
  if (input.userAgentPublicKey.length !== PUBLIC_KEY_LENGTH || input.authSecret.length !== AUTH_SECRET_LENGTH)
    throw new WebPushSubscriptionInvalid("The phone sent a push subscription with wrong keys.");
  const ecdh = createECDH("prime256v1");
  if (input.applicationServerPrivateKey) ecdh.setPrivateKey(input.applicationServerPrivateKey);
  else ecdh.generateKeys();
  const applicationServerPublicKey = ecdh.getPublicKey();
  const ecdhSecret = ecdh.computeSecret(input.userAgentPublicKey);
  const salt = input.salt ?? randomBytes(16);
  const { cek, nonce } = deriveWebPushKeys({
    ecdhSecret,
    authSecret: input.authSecret,
    userAgentPublicKey: input.userAgentPublicKey,
    applicationServerPublicKey,
    salt,
  });
  const key = await crypto.subtle.importKey("raw", new Uint8Array(cek), { name: "AES-GCM" }, false, ["encrypt"]);
  const record = Buffer.concat([input.plaintext, Buffer.from([LAST_RECORD_DELIMITER])]);
  const sealed = Buffer.from(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: new Uint8Array(nonce), tagLength: TAG_LENGTH * 8 },
      key,
      new Uint8Array(record),
    ),
  );
  const header = Buffer.alloc(16 + 4 + 1);
  salt.copy(header, 0);
  header.writeUInt32BE(RECORD_SIZE, 16);
  header.writeUInt8(applicationServerPublicKey.length, 20);
  return Buffer.concat([header, applicationServerPublicKey, sealed]);
}

function privateKeyObject(keys: VapidKeys) {
  const publicKey = base64UrlDecode(keys.publicKey);
  return createPrivateKey({
    key: {
      kty: "EC",
      crv: "P-256",
      d: keys.privateKey,
      x: publicKey.subarray(1, 33).toString("base64url"),
      y: publicKey.subarray(33, 65).toString("base64url"),
    },
    format: "jwk",
  });
}

function vapidAuthorization(endpoint: string, keys: VapidKeys, subject: string, nowMs: number): string {
  const audience = new URL(endpoint).origin;
  const header = Buffer.from(JSON.stringify({ typ: "JWT", alg: "ES256" })).toString("base64url");
  const claims = Buffer.from(
    JSON.stringify({ aud: audience, exp: Math.floor(nowMs / 1000) + VAPID_LIFETIME_SECONDS, sub: subject }),
  ).toString("base64url");
  const unsigned = `${header}.${claims}`;
  const signature = sign("sha256", Buffer.from(unsigned), { key: privateKeyObject(keys), dsaEncoding: "ieee-p1363" });
  return `vapid t=${unsigned}.${signature.toString("base64url")}, k=${keys.publicKey}`;
}

export interface WebPushRequest {
  url: string;
  headers: Record<string, string>;
  body: Buffer;
}

export async function buildWebPushRequest(input: {
  target: WebPushTarget;
  payload: string;
  keys: VapidKeys;
  subject: string;
  topic: string | null;
  nowMs: number;
  ttlSeconds: number;
}): Promise<WebPushRequest> {
  const body = await encryptWebPushPayload({
    plaintext: Buffer.from(input.payload, "utf8"),
    userAgentPublicKey: base64UrlDecode(input.target.p256dh),
    authSecret: base64UrlDecode(input.target.auth),
  });
  const headers: Record<string, string> = {
    "Content-Type": "application/octet-stream",
    "Content-Encoding": "aes128gcm",
    TTL: String(input.ttlSeconds),
    Urgency: "high",
    Authorization: vapidAuthorization(input.target.endpoint, input.keys, input.subject, input.nowMs),
  };
  if (input.topic !== null) headers.Topic = input.topic;
  return { url: input.target.endpoint, headers, body };
}

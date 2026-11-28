import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { chmod, mkdir, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { isDynamicRecord, isString } from "@openbot/contracts/runtime-values";

export interface PersonalWebDevice {
  id: string;
  name: string;
  tokenHash: string;
  createdAt: string;
}

const DEVICE_NAME_LIMIT = 80;
const DEVICE_LIMIT = 20;

function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("base64url");
}

function sameHash(left: string, right: string): boolean {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

function decodeDevice(value: unknown): PersonalWebDevice | null {
  if (!isDynamicRecord(value)) return null;
  const { id, name, tokenHash, createdAt } = value;
  if (!isString(id) || !isString(name) || !isString(tokenHash) || !isString(createdAt)) return null;
  return { id, name, tokenHash, createdAt };
}

function readDevices(path: string): PersonalWebDevice[] {
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8"));
    if (!isDynamicRecord(parsed) || !Array.isArray(parsed.devices)) return [];
    return parsed.devices.flatMap((entry) => decodeDevice(entry) ?? []);
  } catch {
    return [];
  }
}

export function personalWebDeviceName(value: unknown): string {
  const text = isString(value) ? value.replace(/\s+/gu, " ").trim() : "";
  return text.slice(0, DEVICE_NAME_LIMIT) || "iPhone";
}

export class PersonalWebDevices {
  readonly #path: string;
  #devices: PersonalWebDevice[];
  #writing: Promise<void> = Promise.resolve();

  constructor(path: string) {
    this.#path = path;
    this.#devices = readDevices(path);
  }

  list(): readonly PersonalWebDevice[] {
    return this.#devices;
  }

  find(token: string): PersonalWebDevice | null {
    if (!token) return null;
    const hash = hashToken(token);
    return this.#devices.find((device) => sameHash(device.tokenHash, hash)) ?? null;
  }

  async add(name: string, now: Date): Promise<{ device: PersonalWebDevice; token: string }> {
    const token = randomBytes(32).toString("base64url");
    const device: PersonalWebDevice = {
      id: randomUUID(),
      name: personalWebDeviceName(name),
      tokenHash: hashToken(token),
      createdAt: now.toISOString(),
    };
    this.#devices = [...this.#devices, device].slice(-DEVICE_LIMIT);
    await this.#save();
    return { device, token };
  }

  async remove(deviceId: string): Promise<void> {
    this.#devices = this.#devices.filter((device) => device.id !== deviceId);
    await this.#save();
  }

  #save(): Promise<void> {
    const devices = this.#devices;
    const path = this.#path;
    this.#writing = this.#writing.then(async () => {
      await mkdir(dirname(path), { recursive: true });
      const temporary = `${path}.${randomUUID()}.tmp`;
      await writeFile(temporary, `${JSON.stringify({ version: 1, devices }, null, 2)}\n`, { mode: 0o600 });
      await rename(temporary, path);
      await chmod(path, 0o600);
    });
    return this.#writing;
  }
}

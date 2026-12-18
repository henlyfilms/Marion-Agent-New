import { mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { MARION_CODE_RATES_FILE, MARION_CODE_SETTINGS_FILE, UsagePriceCatalog } from "./usage-price-catalog";

const folders: string[] = [];

function folder(): string {
  const path = mkdtempSync(join(tmpdir(), "marion-price-catalog-"));
  folders.push(path);
  return path;
}

function writeRates(directory: string, models: Record<string, number>, stamp: number): void {
  const document = Object.fromEntries(
    Object.entries(models).map(([name, input]) => [
      name,
      { input_cost_per_token: input, output_cost_per_token: input * 2 },
    ]),
  );
  const path = join(directory, MARION_CODE_RATES_FILE);
  writeFileSync(path, JSON.stringify({ fetchedAtMs: 1_800_000_000_000, document }));
  utimesSync(path, stamp, stamp);
}

async function loaded(read: () => boolean): Promise<void> {
  const deadline = Date.now() + 5_000;
  while (!read()) {
    if (Date.now() > deadline) throw new Error("The price catalog did not load.");
    await new Promise((done) => setTimeout(done, 5));
  }
}

afterEach(() => {
  for (const path of folders.splice(0)) rmSync(path, { recursive: true, force: true });
});

describe("UsagePriceCatalog", () => {
  it("loads the catalog in the background and never waits for it", async () => {
    const directory = folder();
    writeRates(directory, { "lab-model": 1e-6 }, 1_000);
    let now = 0;
    const catalog = new UsagePriceCatalog(directory, () => now);
    expect(catalog.sources().rates.size).toBe(0);
    await loaded(() => catalog.sources().rates.has("lab-model"));
    expect(catalog.sources().ratesFetchedAt).toBe(new Date(1_800_000_000_000).toISOString());

    writeRates(directory, { "lab-model": 2e-6, "next-model": 1e-6 }, 2_000);
    const before = catalog.sources();
    now = 10_000;
    const during = catalog.sources();
    expect(during).toBe(before);
    expect(during.rates.get("lab-model")?.inputCostPerToken).toBe(1e-6);
    await loaded(() => catalog.sources().rates.has("next-model"));
    expect(catalog.sources().rates.get("lab-model")?.inputCostPerToken).toBe(2e-6);
  });

  it("keeps the rates when only the owner's prices change", async () => {
    const directory = folder();
    writeRates(directory, { "lab-model": 1e-6 }, 1_000);
    let now = 0;
    const catalog = new UsagePriceCatalog(directory, () => now);
    catalog.sources();
    await loaded(() => catalog.sources().rates.size > 0);
    const rates = catalog.sources().rates;
    writeFileSync(
      join(directory, MARION_CODE_SETTINGS_FILE),
      JSON.stringify({
        usagePriceOverrides: { "agent-model": { inputCostPerMillionTokens: 1, outputCostPerMillionTokens: 2 } },
      }),
    );
    now = 10_000;
    catalog.sources();
    await loaded(() => catalog.sources().overrides.has("agent-model"));
    expect(catalog.sources().rates).toBe(rates);
  });

  it("reads at once when a worker asks for it", () => {
    const directory = folder();
    writeRates(directory, { "lab-model": 1e-6 }, 1_000);
    const catalog = new UsagePriceCatalog(directory);
    expect(catalog.readNow().rates.has("lab-model")).toBe(true);
    expect(catalog.sources().rates.has("lab-model")).toBe(true);
  });
});

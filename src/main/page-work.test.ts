import { describe, expect, it } from "vitest";
import { pageWork, pageWorkActive } from "./page-work";

describe("page work", () => {
  it("is active while an upload runs, also when it fails", async () => {
    let finish: (value: string) => void = () => undefined;
    const running = pageWork(() => new Promise<string>((done) => (finish = done)));
    expect(pageWorkActive()).toBe(true);
    finish("done");
    await expect(running).resolves.toBe("done");
    expect(pageWorkActive()).toBe(false);
    await expect(pageWork(() => Promise.reject(new Error("failed")))).rejects.toThrow("failed");
    expect(pageWorkActive()).toBe(false);
  });
});

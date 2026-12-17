import { expect, it } from "vitest";
import { ollamaServerAddress } from "./ollama-server";

it.each([
  ["[::1]", "http://[::1]:11434"],
  ["http://[::1]", "http://[::1]:11434"],
  ["[::1]:9000", "http://[::1]:9000"],
  ["127.0.0.1", "http://127.0.0.1:11434"],
  ["http://example.test:80", "http://example.test"],
])("reads the address of OLLAMA_HOST %s", (host, address) => {
  expect(ollamaServerAddress({ OLLAMA_HOST: host })).toBe(address);
});

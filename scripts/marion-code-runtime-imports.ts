import { readdirSync, readFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { join } from "node:path";

const DOUBLE_QUOTED_SPECIFIER = String.raw`"([^"'./][^"']*)"`;
const QUOTED_SPECIFIER = String.raw`["'\`]([^"'\`./][^"'\`]*)["'\`]`;
const PACKAGE_SPECIFIER = /^(@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*(\/[\w.@/-]*)?$/i;
const SKIPPED_DIRECTORIES = new Set(["client", "node_modules"]);
const BUN_ONLY_BUILTINS = new Set(["undici", "ws"]);
const BUILTINS = new Set(
  builtinModules
    .filter((name) => !name.startsWith("bun") && !BUN_ONLY_BUILTINS.has(name))
    .flatMap((name) => [name, `node:${name}`]),
);

const STATIC_IMPORT_PATTERNS = [
  new RegExp(String.raw`\bfrom\s*${DOUBLE_QUOTED_SPECIFIER}`, "g"),
  new RegExp(String.raw`\bimport\s*\(\s*${QUOTED_SPECIFIER}\s*\)`, "g"),
  new RegExp(String.raw`\bimport\s*${DOUBLE_QUOTED_SPECIFIER}`, "g"),
] as const;

function escapeIdentifier(identifier: string): string {
  return identifier.replaceAll("$", "\\$");
}

function requireCallPatterns(source: string): RegExp[] {
  const aliases = new Set(["require"]);
  for (const match of source.matchAll(/([\w$]+)\s*=\s*(?:[\w$]+\.)?createRequire\(/g)) {
    if (match[1]) aliases.add(match[1]);
  }
  return [...aliases].map(
    (alias) => new RegExp(String.raw`(?<![\w$.])${escapeIdentifier(alias)}(?:\.resolve)?\(\s*${QUOTED_SPECIFIER}`, "g"),
  );
}

function packageNameOf(specifier: string): string | null {
  if (BUILTINS.has(specifier) || specifier.startsWith("node:")) return null;
  if (!PACKAGE_SPECIFIER.test(specifier)) return null;
  const parts = specifier.split("/");
  return specifier.startsWith("@") ? parts.slice(0, 2).join("/") : (parts[0] ?? null);
}

function findRuntimeLoadedPackagesInSource(source: string): Set<string> {
  const found = new Set<string>();
  for (const pattern of [...STATIC_IMPORT_PATTERNS, ...requireCallPatterns(source)]) {
    for (const match of source.matchAll(pattern)) {
      const name = match[1] ? packageNameOf(match[1]) : null;
      if (name) found.add(name);
    }
  }
  return found;
}

export function findRuntimeLoadedPackages(distDirectory: string): Map<string, string[]> {
  const loadedBy = new Map<string, string[]>();
  const visit = (directory: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) {
        if (!SKIPPED_DIRECTORIES.has(entry.name)) visit(path);
        continue;
      }
      if (!/\.(?:m|c)?js$/.test(entry.name)) continue;
      for (const name of findRuntimeLoadedPackagesInSource(readFileSync(path, "utf8"))) {
        const files = loadedBy.get(name) ?? [];
        files.push(entry.name);
        loadedBy.set(name, files);
      }
    }
  };
  visit(distDirectory);
  return loadedBy;
}

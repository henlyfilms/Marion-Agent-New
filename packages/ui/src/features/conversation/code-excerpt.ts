import { type ChatPreviewKind, chatPreviewKind } from "@marion/contracts/chat-preview";

export type CodeExcerptKind = ChatPreviewKind | "code";

const EXCERPT_LENGTH = 90;
const MERMAID_LABEL = /(?:\[\[?|\(\(?|\{\{?)"?([^\])}"]+?)"?(?:\]\]?|\)\)?|\}\}?)/gu;
const MERMAID_EDGE_LABEL = /\|([^|]+)\|/gu;

function clip(text: string): string {
  const flat = text.replace(/\s+/gu, " ").trim();
  return flat.length > EXCERPT_LENGTH ? `${flat.slice(0, EXCERPT_LENGTH - 1).trimEnd()}…` : flat;
}

function withoutTags(text: string): string {
  return text.replace(/<br\s*\/?>/giu, " ").replace(/<[^>]*>/gu, " ");
}

function mermaidWords(code: string): string {
  const labels: string[] = [];
  for (const line of code.split("\n").slice(1)) {
    for (const match of line.matchAll(MERMAID_LABEL)) {
      const label = clip(withoutTags(match[1] ?? ""));
      if (label && !labels.includes(label)) labels.push(label);
    }
    for (const match of line.matchAll(MERMAID_EDGE_LABEL)) {
      const label = clip(withoutTags(match[1] ?? ""));
      if (label && !labels.includes(label)) labels.push(label);
    }
  }
  return labels.join(", ");
}

function htmlWords(code: string): string {
  const page = new DOMParser().parseFromString(code, "text/html");
  for (const hidden of page.querySelectorAll("script, style, template, noscript")) hidden.remove();
  const walker = page.createTreeWalker(page.body, NodeFilter.SHOW_TEXT);
  const parts: string[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) parts.push(node.textContent ?? "");
  return parts.join(" ");
}

function codeWords(code: string): string {
  return code.split("\n").find((line) => line.trim() !== "") ?? "";
}

export function codeExcerpt(language: string | undefined, code: string): { kind: CodeExcerptKind; words: string } {
  const kind = chatPreviewKind(language) ?? "code";
  const words = kind === "mermaid" ? mermaidWords(code) : kind === "html" ? htmlWords(code) : codeWords(code);
  return { kind, words: clip(words) };
}

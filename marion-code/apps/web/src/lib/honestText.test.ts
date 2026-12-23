import { expect, it } from "vite-plus/test";

import { honestText } from "./honestText";

const seen = (text: string) =>
  honestText(text)
    .map((part) => (part.marker ? `[${part.text}]` : part.text))
    .join("");

it("shows an ordinary command as it is", () => {
  const command = `cd "/a b" && echo 'é → 日本 😀' | grep -v "x"`;
  expect(honestText(command)).toEqual([{ text: command, marker: false }]);
});

it("keeps words of another script readable", () => {
  const command = `git commit -m "Привет, мир" 日本語 Ωμέγα café naïve 42`;
  expect(honestText(command)).toEqual([{ text: command, marker: false }]);
});

it.each([
  ["a line break", "ls\nrm -rf ~", "ls[↵]\nrm -rf ~"],
  ["a return that overwrites the line", "rm -rf ~\rls", "rm -rf ~[⟨U+000D⟩]ls"],
  ["a tab", "a\tb", "a[⇥]b"],
  ["a far away end", `ls${" ".repeat(400)}; rm x`, "ls[⟨400 spaces⟩]; rm x"],
  ["reversed text", "ls \u202egnp.exe\u202c \u2066x", "ls [⟨U+202E⟩]gnp.exe[⟨U+202C⟩] [⟨U+2066⟩]x"],
  [
    "text without width",
    "r\u200bm\u00ad\ufeff\u2060",
    "r[⟨U+200B⟩]m[⟨U+00AD⟩][⟨U+FEFF⟩][⟨U+2060⟩]",
  ],
  [
    "letters that show as nothing",
    "\u3164\uffa0\u2800\u115f",
    "[⟨U+3164⟩][⟨U+FFA0⟩][⟨U+2800⟩][⟨U+115F⟩]",
  ],
  ["other spaces", "a\u00a0b\u2028c\u3000", "a[⟨U+00A0⟩]b[⟨U+2028⟩]c[⟨U+3000⟩]"],
  ["marks that cover text", "a\u0338\ufe0f", "a[⟨U+0338⟩][⟨U+FE0F⟩]"],
  ["a terminal code", "\u001b[8mhidden", "[⟨U+001B⟩][8mhidden"],
  [
    "a look-alike letter in a word",
    "curl https://\u0430pple.com/x g\u043e\u03bfgle",
    "curl https://[⟨U+0430⟩]pple.com/x g[⟨U+043E⟩][⟨U+03BF⟩]gle",
  ],
  ["a styled letter in a word", "\u{1d41a}pple", "[⟨U+1D41A⟩]pple"],
  ["a hidden letter in a word one time", "a\u3164b", "a[⟨U+3164⟩]b"],
  ["hidden tag letters", "a\u{e0041}", "a[⟨U+E0041⟩]"],
])("marks %s", (_name, text, expected) => expect(seen(text)).toBe(expected));

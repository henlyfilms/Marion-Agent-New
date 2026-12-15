import { createHash } from "node:crypto";
import { sourceText } from "@marion/i18n/source";

export type PhonePairingState = "unpaired" | "refused" | "locked";

const MESSAGE_KEYS = {
  unpaired: "error.connector.phonePageUnpaired",
  refused: "error.connector.phonePageRefused",
  locked: "error.connector.phonePageLocked",
} as const;

const PAIRING_SCRIPT =
  'const code=new URLSearchParams(location.hash.slice(1)).get("code");if(code){history.replaceState(null,"",location.pathname);const form=document.getElementById("pair");form.elements.code.value=code;document.body.dataset.pairing="";form.submit();}';

export const PHONE_PAIRING_SCRIPT_HASH = `sha256-${createHash("sha256").update(PAIRING_SCRIPT).digest("base64")}`;

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/gu, (character) => `&#${character.charCodeAt(0)};`);
}

export function phonePairingPage(state: PhonePairingState): string {
  const title = escapeHtml(sourceText("error.connector.phonePageTitle"));
  const message = escapeHtml(sourceText(MESSAGE_KEYS[state]));
  const label = escapeHtml(sourceText("error.connector.phonePageLinkLabel"));
  const pair = escapeHtml(sourceText("error.connector.phonePagePair"));
  const opening = escapeHtml(sourceText("error.connector.phonePageOpening"));
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />
<meta name="color-scheme" content="light dark" />
<title>${title}</title>
<style>
body{margin:0;font:16px/1.45 -apple-system,BlinkMacSystemFont,system-ui,sans-serif;background:#101114;color:#e9eaee;display:flex;min-height:100vh;align-items:center;justify-content:center;padding:24px;box-sizing:border-box}
main{max-width:420px;width:100%;border:1px solid #2a2d35;border-radius:10px;padding:24px;background:#16181d}
h1{font-size:20px;margin:0 0 12px}
p{margin:0 0 20px;color:#b9bcc6}
label{display:block;font-size:13px;margin-bottom:6px;color:#b9bcc6}
input{width:100%;box-sizing:border-box;font:inherit;padding:10px 12px;border-radius:10px;border:1px solid #2a2d35;background:#0d0e11;color:inherit}
button{margin-top:12px;width:100%;min-height:44px;font:inherit;font-weight:600;padding:10px 12px;border-radius:10px;border:0;background:#2f6fed;color:#fff}
.opening{display:none}
body[data-pairing] .opening{display:block}
body[data-pairing] form,body[data-pairing] .message{display:none}
</style>
</head>
<body>
<main>
<h1>${title}</h1>
<p class="message">${message}</p>
<p class="opening" role="status">${opening}</p>
<form id="pair" method="post" action="/pair">
<label for="code">${label}</label>
<input id="code" name="code" type="text" autocomplete="off" autocapitalize="off" spellcheck="false" required />
<button type="submit">${pair}</button>
</form>
</main>
<script>${PAIRING_SCRIPT}</script>
</body>
</html>`;
}

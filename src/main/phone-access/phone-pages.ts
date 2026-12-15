import { createHash } from "node:crypto";
import { sourceText } from "@marion/i18n/source";

export type PhonePairingState = "unpaired" | "refused" | "locked";

const MESSAGE_KEYS = {
  unpaired: "error.connector.phonePageUnpaired",
  refused: "error.connector.phonePageRefused",
  locked: "error.connector.phonePageLocked",
} as const;

const PAIRING_SCRIPT = [
  "const form=document.getElementById('pair');",
  "const input=form.elements.code;",
  "const standalone=navigator.standalone===true||matchMedia('(display-mode: standalone)').matches;",
  "if(standalone)document.body.dataset.standalone='';",
  "const send=()=>{document.body.dataset.pairing='';form.submit();};",
  "const code=new URLSearchParams(location.hash.slice(1)).get('code');",
  "if(code){history.replaceState(null,'',location.pathname);input.value=code;send();}",
  "input.addEventListener('input',()=>{if(/^\\d{8}$/.test(input.value.replace(/[\\s-]/g,'')))send();});",
  "form.addEventListener('submit',()=>{document.body.dataset.pairing='';});",
].join("");

export const PHONE_PAIRING_SCRIPT_HASH = `sha256-${createHash("sha256").update(PAIRING_SCRIPT).digest("base64")}`;

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/gu, (character) => `&#${character.charCodeAt(0)};`);
}

const STYLE = `
:root{color-scheme:light dark;--bg:#101114;--panel:#16181d;--line:#2a2d35;--text:#e9eaee;--muted:#b9bcc6;--field:#0d0e11;--accent:#2f6fed}
@media (prefers-color-scheme:light){:root{--bg:#f4f5f7;--panel:#fff;--line:#d9dce3;--text:#16181d;--muted:#555a66;--field:#f7f8fa;--accent:#2563eb}}
*{box-sizing:border-box}
body{margin:0;font:16px/1.45 -apple-system,BlinkMacSystemFont,system-ui,sans-serif;background:var(--bg);color:var(--text);display:flex;min-height:100dvh;align-items:center;justify-content:center;padding:max(24px,env(safe-area-inset-top)) max(16px,env(safe-area-inset-right)) max(24px,env(safe-area-inset-bottom)) max(16px,env(safe-area-inset-left))}
main{max-width:420px;width:100%;border:1px solid var(--line);border-radius:16px;padding:24px 20px;background:var(--panel)}
h1{font-size:22px;line-height:1.25;margin:0 0 8px}
p{margin:0 0 12px;color:var(--muted)}
.message{color:var(--text);font-weight:600}
.standalone{display:none}
body[data-standalone] .standalone{display:block}
label{display:block;font-size:14px;margin:8px 0 6px;color:var(--muted)}
input{width:100%;font:600 26px/1.2 ui-monospace,SFMono-Regular,Menlo,monospace;letter-spacing:.18em;text-align:center;padding:12px;border-radius:12px;border:1px solid var(--line);background:var(--field);color:inherit;font-variant-numeric:tabular-nums}
input::placeholder{color:var(--muted);opacity:.55}
input:focus{outline:2px solid var(--accent);outline-offset:1px}
.hint{font-size:13px;margin:8px 0 0}
button,.again{display:flex;align-items:center;justify-content:center;margin-top:16px;width:100%;min-height:48px;font:inherit;font-weight:600;padding:10px 12px;border-radius:12px;border:0;background:var(--accent);color:#fff;text-decoration:none;transition:opacity 120ms cubic-bezier(.32,.72,0,1)}
button:active,.again:active{opacity:.86}
.again{background:transparent;color:var(--accent);border:1px solid var(--line);margin-top:10px}
.opening{display:none}
body[data-pairing] .opening{display:block}
body[data-pairing] form,body[data-pairing] .message,body[data-pairing] .again,body[data-pairing] .where{display:none}
`;

export function phonePairingPage(state: PhonePairingState): string {
  const title = escapeHtml(sourceText("error.connector.phonePageTitle"));
  const message = escapeHtml(sourceText(MESSAGE_KEYS[state]));
  const where = escapeHtml(sourceText("error.connector.phonePageWhere"));
  const standalone = escapeHtml(sourceText("error.connector.phonePageStandalone"));
  const label = escapeHtml(sourceText("error.connector.phonePageLinkLabel"));
  const hint = escapeHtml(sourceText("error.connector.phonePageLinkHint"));
  const pair = escapeHtml(sourceText("error.connector.phonePagePair"));
  const again = escapeHtml(sourceText("error.connector.phonePageAgain"));
  const opening = escapeHtml(sourceText("error.connector.phonePageOpening"));
  const againLink = state === "unpaired" ? "" : `\n<a class="again" href="/pair">${again}</a>`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />
<meta name="color-scheme" content="light dark" />
<meta name="apple-mobile-web-app-capable" content="yes" />
<meta name="apple-mobile-web-app-title" content="Marion Agent" />
<link rel="apple-touch-icon" sizes="180x180" href="/__marion/icon-180.png" />
<link rel="manifest" href="/__marion/manifest.webmanifest" />
<title>${title}</title>
<style>${STYLE}</style>
</head>
<body data-state="${state}">
<main>
<h1>${title}</h1>
<p class="message" role="${state === "unpaired" ? "status" : "alert"}">${message}</p>
<p class="where">${where}</p>
<p class="standalone where">${standalone}</p>
<p class="opening" role="status">${opening}</p>
<form id="pair" method="post" action="/pair">
<label for="code">${label}</label>
<input id="code" name="code" type="text" inputmode="numeric" autocomplete="one-time-code" autocapitalize="off" autocorrect="off" spellcheck="false" enterkeyhint="go" placeholder="0000 0000" required />
<p class="hint">${hint}</p>
<button type="submit">${pair}</button>
</form>${againLink}
</main>
<script>${PAIRING_SCRIPT}</script>
</body>
</html>`;
}

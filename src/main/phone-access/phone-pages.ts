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
  "const standalone=navigator.standalone===true||matchMedia('(display-mode: standalone)').matches;",
  "if(standalone)document.body.dataset.standalone='';",
  "if(form){",
  "const input=form.elements.code;",
  "const send=()=>{document.body.dataset.pairing='';form.submit();};",
  "const code=new URLSearchParams(location.hash.slice(1)).get('code');",
  "if(code){history.replaceState(null,'',location.pathname);input.value=code;send();}",
  "input.addEventListener('input',()=>{if(/^\\d{8}$/.test(input.value.replace(/[\\s-]/g,'')))send();});",
  "form.addEventListener('submit',()=>{document.body.dataset.pairing='';});",
  "}",
].join("");

export const PHONE_PAIRING_SCRIPT_HASH = `sha256-${createHash("sha256").update(PAIRING_SCRIPT).digest("base64")}`;

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/gu, (character) => `&#${character.charCodeAt(0)};`);
}

const STYLE = `
:root{color-scheme:light dark;--bg:#1a1a1a;--text:#f2f2f2;--muted:#a3a3a3;--line:#333;--field:#232323;--primary:#f2f2f2;--on-primary:#141414;--danger:#f87171}
@media (prefers-color-scheme:light){:root{--bg:#f7f7f7;--text:#171717;--muted:#5c5c5c;--line:#dcdcdc;--field:#fff;--primary:#171717;--on-primary:#fafafa;--danger:#c2410c}}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;font:16px/1.45 -apple-system,BlinkMacSystemFont,system-ui,sans-serif;background:var(--bg);color:var(--text);display:flex;min-height:100dvh;justify-content:center;padding:max(32px,env(safe-area-inset-top)) max(24px,env(safe-area-inset-right)) max(24px,env(safe-area-inset-bottom)) max(24px,env(safe-area-inset-left))}
main{width:100%;max-width:360px;margin-top:min(14vh,96px)}
.icon{display:block;width:64px;height:64px;border-radius:15px;margin:0 0 20px}
h1{font-size:26px;line-height:1.2;margin:0 0 10px;letter-spacing:-.01em}
p{margin:0 0 12px;color:var(--muted)}
.message{color:var(--text);font-weight:600}
body[data-state="refused"] .message,body[data-state="locked"] .message{color:var(--danger)}
.standalone{display:none}
body[data-standalone] .standalone{display:block}
label{display:block;font-size:14px;margin:20px 0 6px;color:var(--muted)}
input{width:100%;font:600 26px/1.2 ui-monospace,SFMono-Regular,Menlo,monospace;letter-spacing:.18em;text-align:center;padding:12px;border-radius:12px;border:1px solid var(--line);background:var(--field);color:inherit;font-variant-numeric:tabular-nums}
input::placeholder{color:var(--muted);opacity:.5}
input:focus{outline:2px solid var(--text);outline-offset:1px}
.hint{font-size:13px;margin:8px 0 0}
.primary{display:flex;align-items:center;justify-content:center;margin-top:20px;width:100%;min-height:50px;font:inherit;font-weight:600;padding:10px 12px;border-radius:14px;border:0;background:var(--primary);color:var(--on-primary);text-decoration:none;-webkit-tap-highlight-color:transparent;transition:opacity 160ms cubic-bezier(.32,.72,0,1)}
.primary:active{opacity:.8}
.opening{display:none}
body[data-pairing] .opening{display:block}
body[data-pairing] form,body[data-pairing] .message,body[data-pairing] .where{display:none}
@media (max-height:620px){body{padding-top:max(16px,env(safe-area-inset-top))}main{margin-top:0}.icon{width:44px;height:44px;border-radius:10px;margin-bottom:12px}h1{font-size:22px;margin-bottom:6px}p{margin-bottom:8px}label{margin-top:12px}.primary{margin-top:14px}}
@media (prefers-reduced-motion:reduce){.primary{transition:none}}
`;

export function phoneAppNames(computer: string | null): { name: string; shortName: string } {
  return computer === null
    ? { name: "Marion Agent", shortName: "Marion" }
    : { name: `Marion ${computer}`, shortName: `Marion ${computer}` };
}

export function phonePairingPage(state: PhonePairingState, computer: string | null): string {
  const title = escapeHtml(sourceText("error.connector.phonePageTitle"));
  const message = escapeHtml(sourceText(MESSAGE_KEYS[state]));
  const where = escapeHtml(
    sourceText(computer === null ? "error.connector.phonePageWhere" : "error.connector.phonePageWhereComputer"),
  );
  const standalone = escapeHtml(sourceText("error.connector.phonePageStandalone"));
  const label = escapeHtml(sourceText("error.connector.phonePageLinkLabel"));
  const hint = escapeHtml(sourceText("error.connector.phonePageLinkHint"));
  const pair = escapeHtml(sourceText("error.connector.phonePagePair"));
  const again = escapeHtml(sourceText("error.connector.phonePageAgain"));
  const opening = escapeHtml(sourceText("error.connector.phonePageOpening"));
  const action =
    state === "locked"
      ? `<a class="primary" href="/pair">${again}</a>`
      : `<form id="pair" method="post" action="/pair">
<label for="code">${label}</label>
<input id="code" name="code" type="text" inputmode="numeric" autocomplete="one-time-code" autocapitalize="off" autocorrect="off" spellcheck="false" enterkeyhint="go" placeholder="0000 0000" required />
<p class="hint">${hint}</p>
<button class="primary" type="submit">${pair}</button>
</form>`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />
<meta name="color-scheme" content="light dark" />
<meta name="apple-mobile-web-app-capable" content="yes" />
<meta name="apple-mobile-web-app-title" content="${escapeHtml(phoneAppNames(computer).name)}" />
<link rel="apple-touch-icon" sizes="180x180" href="/__marion/icon-180.png" />
<link rel="manifest" href="/__marion/manifest.webmanifest" />
<title>${title}</title>
<style>${STYLE}</style>
</head>
<body data-state="${state}">
<main>
<img class="icon" src="/__marion/icon-180.png" alt="" width="64" height="64" />
<h1>${title}</h1>
<p class="message" role="${state === "unpaired" ? "status" : "alert"}">${message}</p>
<p class="where">${where}</p>
<p class="standalone where">${standalone}</p>
<p class="opening" role="status">${opening}</p>
${action}
</main>
<script>${PAIRING_SCRIPT}</script>
</body>
</html>`;
}

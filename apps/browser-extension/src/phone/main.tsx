import "../extension.css";
import "./phone.css";
import { formatLocale, loadLocale, localeDirection, resolveLocale } from "@openbot/i18n";
import { TextProvider } from "@openbot/ui/text";
import { render } from "@solidjs/web";
import { PhoneApp } from "./PhoneApp";

const root = document.getElementById("root");
if (!root) throw new Error("The phone app has no root element.");
const locale = resolveLocale("system", navigator.language);
document.documentElement.lang = locale;
document.documentElement.dir = localeDirection(locale);

const light = window.matchMedia("(prefers-color-scheme: light)");
const applyScheme = () =>
  light.matches
    ? document.documentElement.setAttribute("data-openbot-color-scheme", "light")
    : document.documentElement.removeAttribute("data-openbot-color-scheme");
applyScheme();
light.addEventListener("change", applyScheme);

await loadLocale(locale).catch(() => undefined);
render(
  () => (
    <TextProvider locale={locale} formatLocale={formatLocale("system", navigator.language)}>
      <PhoneApp />
    </TextProvider>
  ),
  root,
);

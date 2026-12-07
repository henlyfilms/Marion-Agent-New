import { PHONE_RESOURCE_SCHEMES, phoneResourcePath } from "@marion/contracts/phone-wire";

const URL_ATTRIBUTES = ["src", "href", "poster", "data"] as const;
const SCHEME_PATTERN = new RegExp(`(${PHONE_RESOURCE_SCHEMES.join("|")})://[^\\s"')]+`, "gu");

function rewriteUrl(value: string): string {
  return phoneResourcePath(value) ?? value;
}

function rewriteText(value: string): string {
  return value.includes("://") ? value.replace(SCHEME_PATTERN, (match) => rewriteUrl(match)) : value;
}

function rewriteAttribute(name: string, value: string): string {
  const lower = name.toLowerCase();
  if (lower === "style" || lower === "srcset") return rewriteText(value);
  return URL_ATTRIBUTES.some((attribute) => attribute === lower) ? rewriteUrl(value) : value;
}

function patchSetter(prototype: HTMLElement, property: string): void {
  const descriptor = Object.getOwnPropertyDescriptor(prototype, property);
  const set = descriptor?.set;
  if (!descriptor || !set) return;
  Object.defineProperty(prototype, property, {
    ...descriptor,
    set(this: Element, value: unknown) {
      set.call(this, typeof value === "string" ? rewriteUrl(value) : value);
    },
  });
}

function rewriteElement(element: Element): void {
  for (const attribute of [...URL_ATTRIBUTES, "style", "srcset"]) {
    const value = element.getAttribute(attribute);
    if (value === null || !value.includes("://")) continue;
    const next = rewriteAttribute(attribute, value);
    if (next !== value) element.setAttribute(attribute, next);
  }
}

function rewriteTree(root: Element): void {
  rewriteElement(root);
  for (const element of root.querySelectorAll("[src],[href],[poster],[data],[style],[srcset]")) rewriteElement(element);
}

export function installPhoneUrlRewrite(): void {
  const setAttribute = Element.prototype.setAttribute;
  Element.prototype.setAttribute = function phoneSetAttribute(this: Element, name: string, value: string) {
    setAttribute.call(this, name, rewriteAttribute(name, String(value)));
  };
  patchSetter(HTMLImageElement.prototype, "src");
  patchSetter(HTMLImageElement.prototype, "srcset");
  patchSetter(HTMLMediaElement.prototype, "src");
  patchSetter(HTMLVideoElement.prototype, "poster");
  patchSetter(HTMLSourceElement.prototype, "src");
  patchSetter(HTMLIFrameElement.prototype, "src");
  patchSetter(HTMLAnchorElement.prototype, "href");
  patchSetter(HTMLObjectElement.prototype, "data");

  const setProperty = CSSStyleDeclaration.prototype.setProperty;
  CSSStyleDeclaration.prototype.setProperty = function phoneSetProperty(
    this: CSSStyleDeclaration,
    property: string,
    value: string | null,
    priority?: string,
  ) {
    setProperty.call(this, property, value === null ? null : rewriteText(String(value)), priority);
  };

  const fetchOriginal = window.fetch.bind(window);
  const phoneFetch = (input: RequestInfo | URL, init?: RequestInit) =>
    fetchOriginal(
      typeof input === "string" ? rewriteUrl(input) : input instanceof URL ? rewriteUrl(input.href) : input,
      init,
    );
  Object.defineProperty(window, "fetch", { value: phoneFetch, configurable: true, writable: true });

  const observer = new MutationObserver((records) => {
    for (const record of records) {
      if (record.type === "attributes" && record.target instanceof Element) rewriteElement(record.target);
      for (const node of record.addedNodes) if (node instanceof Element) rewriteTree(node);
    }
  });
  observer.observe(document, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: [...URL_ATTRIBUTES, "style", "srcset"],
  });
}

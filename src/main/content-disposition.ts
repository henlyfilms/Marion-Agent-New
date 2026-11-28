export function inlineContentDisposition(name: string): string {
  try {
    if (!name) return "inline";
    const encoded = encodeURIComponent(name).replace(
      /['()*]/gu,
      (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
    );
    return `inline; filename*=UTF-8''${encoded}`;
  } catch {
    return "inline";
  }
}

export const BROWSER_SIGN_IN_STORAGE_CAPABILITY = "browser-sign-in-storage-v1";

export type BrowserSignInStorage = { origin: string; entries: { name: string; value: string }[] };

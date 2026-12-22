export const DESKTOP_THREAD_PREFIX = "desktop-session:";
const IMPORTED_THREAD_PREFIX = "import:";

/** Threads that are a session of another app. Changes to them stay in Marion Code. */
export const isDesktopSessionThread = (threadId: string): boolean =>
  threadId.startsWith(DESKTOP_THREAD_PREFIX);

/** Threads whose native session another program can have open. */
export const sharesNativeSession = (threadId: string): boolean =>
  isDesktopSessionThread(threadId) || threadId.startsWith(IMPORTED_THREAD_PREFIX);

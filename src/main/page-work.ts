let activePageWork = 0;

export async function pageWork<Result>(run: () => Promise<Result>): Promise<Result> {
  activePageWork += 1;
  try {
    return await run();
  } finally {
    activePageWork -= 1;
  }
}

export function pageWorkActive(): boolean {
  return activePageWork > 0;
}

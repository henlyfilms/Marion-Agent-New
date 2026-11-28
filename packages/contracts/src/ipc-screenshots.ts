export const SCREENSHOT_LIMITS = {
  recent: 3,
  list: 60,
  fileBytes: 40 * 1024 * 1024,
  nameLength: 255,
} as const;

export const SCREENSHOT_THUMBNAIL_PREFIXES = ["data:image/jpeg;base64,", "data:image/png;base64,"] as const;

export interface RecentScreenshot {
  name: string;
  modifiedAt: number;
  size: number;
  thumbnailUrl: string | null;
}

export interface RecentScreenshotList {
  available: boolean;
  folderName: string;
  screenshots: RecentScreenshot[];
}

export interface ListRecentScreenshotsInput {
  limit: number;
}

export interface AttachScreenshotInput {
  name: string;
}

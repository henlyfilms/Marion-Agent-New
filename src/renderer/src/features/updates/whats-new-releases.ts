import type { TranslatedLocale } from "@marion/i18n";
import type { WhatsNewRelease } from "@marion/ui/features/updates/whats-new";
import { z } from "zod";
import { releaseVersion } from "./whats-new-history";
import notesUrl from "./whats-new-releases.json?url&no-inline";

const releaseSchema = z.object({
  version: z.string().refine((value) => releaseVersion(value) !== null),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  notices: z.array(z.string()),
  groups: z.array(z.object({ type: z.enum(["added", "changed", "fixed"]), items: z.array(z.string()) })),
});

export const whatsNewReleasesSchema = z.array(releaseSchema);

async function loadNotes(url: string, signal: AbortSignal): Promise<WhatsNewRelease[]> {
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error("Release notes are unavailable.");
  return whatsNewReleasesSchema.parse(await response.json());
}

export async function loadWhatsNewReleases(signal: AbortSignal, _locale: TranslatedLocale): Promise<WhatsNewRelease[]> {
  return loadNotes(notesUrl, signal);
}

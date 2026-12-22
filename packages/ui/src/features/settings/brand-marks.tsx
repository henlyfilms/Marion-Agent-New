import {
  DISCORD_MARK_PATH,
  GITHUB_MARK_PATH,
  ONEPASSWORD_MARK_PATH,
  PROTON_MARK_PATH,
  SLACK_MARK_PATH,
  STRIPE_MARK_PATH,
  TELEGRAM_MARK_PATH,
  WHATSAPP_MARK_PATH,
} from "@marion/brand/connector-mark-shape";
import type { JSX } from "@solidjs/web";

export function GitHubMark(props: { class?: string | undefined }) {
  return (
    <svg class={props.class} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d={GITHUB_MARK_PATH} />
    </svg>
  );
}

export function SlackMark(props: { class?: string | undefined }) {
  return (
    <svg class={props.class} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d={SLACK_MARK_PATH} />
    </svg>
  );
}

export function DiscordMark(props: { class?: string | undefined }) {
  return (
    <svg class={props.class} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d={DISCORD_MARK_PATH} />
    </svg>
  );
}

export function TelegramMark(props: { class?: string | undefined }) {
  return (
    <svg class={props.class} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d={TELEGRAM_MARK_PATH} />
    </svg>
  );
}

export function WhatsAppMark(props: { class?: string | undefined }) {
  return (
    <svg class={props.class} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d={WHATSAPP_MARK_PATH} />
    </svg>
  );
}

function BrandTile(props: { background: string; children: JSX.Element }) {
  return (
    <svg class="connector-brand-tile" viewBox="-6 -6 36 36" aria-hidden="true">
      <rect x="-6" y="-6" width="36" height="36" fill={props.background} />
      {props.children}
    </svg>
  );
}

export function StripeTile() {
  return (
    <BrandTile background="#635BFF">
      <path d={STRIPE_MARK_PATH} fill="#FFFFFF" />
    </BrandTile>
  );
}

export function GitHubTile() {
  return (
    <BrandTile background="#181717">
      <path d={GITHUB_MARK_PATH} fill="#FFFFFF" />
    </BrandTile>
  );
}

export function OnePasswordTile() {
  return (
    <BrandTile background="#3B66BC">
      <path d={ONEPASSWORD_MARK_PATH} fill="#FFFFFF" />
    </BrandTile>
  );
}

const BITWARDEN_SHIELD_PATH =
  "M5.11 2.92h13.8c.208 0 .388.076.54.228a.737.737 0 01.227.539v9.2c0 .687-.134 1.367-.401 2.042a7.618 7.618 0 01-.995 1.797 11.097 11.097 0 01-1.413 1.528c-.547.495-1.052.906-1.515 1.234-.464.327-.947.636-1.45.928-.503.291-.86.489-1.072.593-.212.104-.381.184-.51.24a.687.687 0 01-.31.071.688.688 0 01-.312-.072 13.784 13.784 0 01-.51-.24 20.61 20.61 0 01-1.071-.592 19.133 19.133 0 01-1.45-.928 16.457 16.457 0 01-1.515-1.234 11.11 11.11 0 01-1.414-1.528 7.617 7.617 0 01-.994-1.797 5.502 5.502 0 01-.401-2.042v-9.2c0-.208.076-.387.227-.54a.737.737 0 01.54-.227z";
const BITWARDEN_HALF_PATH = "M12.01 5.22v13.62c.95-.502 1.801-1.05 2.552-1.64 1.877-1.47 2.815-2.907 2.815-4.313V5.22Z";

export function BitwardenTile() {
  return (
    <BrandTile background="#175DDC">
      <path d={BITWARDEN_SHIELD_PATH} fill="#FFFFFF" />
      <path d={BITWARDEN_HALF_PATH} fill="#175DDC" />
    </BrandTile>
  );
}

const GMAIL_MARK_PATH =
  "M24 5.457v13.909c0 .904-.732 1.636-1.636 1.636h-3.819V11.73L12 16.64l-6.545-4.91v9.273H1.636A1.636 1.636 0 0 1 0 19.366V5.457c0-2.023 2.309-3.178 3.927-1.964L5.455 4.64 12 9.548l6.545-4.91 1.528-1.145C21.69 2.28 24 3.434 24 5.457z";

export function GmailTile() {
  return (
    <BrandTile background="#EA4335">
      <path d={GMAIL_MARK_PATH} fill="#FFFFFF" />
    </BrandTile>
  );
}

export function ProtonPassTile() {
  return (
    <BrandTile background="#6D4AFF">
      <path d={PROTON_MARK_PATH} fill="#FFFFFF" />
    </BrandTile>
  );
}

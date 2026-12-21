import { escapeMrkdwnText } from "./mrkdwn";

export interface SlackLinkCta {
  label: string;
  url: string;
  hosts?: readonly string[];
}

export type SlackLinkCtaSection = {
  type: "section";
  text: { type: "mrkdwn"; text: string };
};

function httpsHref(url: string, hosts: readonly string[] | undefined): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:") return null;
  if (parsed.username || parsed.password) return null;
  if (hosts && !hosts.includes(parsed.hostname)) return null;
  return parsed.href.replace(/\|/g, "%7C");
}

export function slackLink(label: string, url: string, hosts?: readonly string[]): string {
  const text = escapeMrkdwnText(label);
  const href = httpsHref(url, hosts);
  return href ? `<${escapeMrkdwnText(href)}|${text}>` : text;
}

export function linkCtaBlock(links: readonly SlackLinkCta[]): SlackLinkCtaSection {
  return {
    type: "section",
    text: {
      type: "mrkdwn",
      text: links.map(({ label, url, hosts }) => slackLink(label, url, hosts)).join("  ·  "),
    },
  };
}

export function previewLinkText(url: string): string {
  return `Preview: ${slackLink(url, url)}`;
}

export function sessionPageUrl(webAppUrl: string, sessionId: string): string {
  return `${webAppUrl.replace(/\/+$/, "")}/session/${encodeURIComponent(sessionId)}`;
}

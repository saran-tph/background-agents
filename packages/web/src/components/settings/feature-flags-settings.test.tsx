// @vitest-environment jsdom
/// <reference types="@testing-library/jest-dom" />

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import * as matchers from "@testing-library/jest-dom/matchers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FeatureFlagState } from "@open-inspect/shared/feature-flags";
import { FeatureFlagsSettings, truncateNote } from "./feature-flags-settings";
import { deniedSettingsCategoryLabel } from "./settings-registry";

expect.extend(matchers);

const state = vi.hoisted(() => ({
  data: undefined as unknown,
  error: undefined as unknown,
  loading: false,
  canManage: true,
  mutate: vi.fn(),
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
  fetch: vi.fn(),
}));

vi.mock("swr", () => ({
  default: () => ({ data: state.data, error: state.error, isLoading: state.loading }),
  mutate: state.mutate,
}));

vi.mock("sonner", () => ({
  toast: { error: state.toastError, success: state.toastSuccess },
}));

vi.mock("@/hooks/use-current-user-authorization", () => ({
  useCurrentUserAuthorization: () => ({
    hasPermission: (permission: string) =>
      permission === "feature_flags.manage" ? state.canManage : true,
  }),
}));

vi.mock("@/lib/browser-api-fetch", () => ({
  browserApiFetch: (...args: unknown[]) => state.fetch(...args),
}));

function flag(
  overrides: Partial<FeatureFlagState> & Pick<FeatureFlagState, "key">
): FeatureFlagState {
  return {
    label: overrides.key,
    description: `${overrides.key} description`,
    risk: "standard",
    envVar: "PIT_REPLY_REWRITE_ENABLED",
    consumer: "control-plane",
    enabled: false,
    source: "env-default",
    changedBy: null,
    changedAt: null,
    note: null,
    ...overrides,
  };
}

const FLAGS: FeatureFlagState[] = [
  flag({
    key: "merge_enabled",
    label: "Pull request merging",
    risk: "high",
    envVar: "PIT_MERGE_ENABLED",
    changedBy: "owner-1",
    changedAt: Date.now() - 60_000,
    source: "override",
    enabled: true,
    note: "<b>release</b> window",
  }),
  flag({
    key: "intent_judge",
    label: "Intent judge",
    risk: "high",
    envVar: "PIT_JUDGE_ENABLED",
    source: "env-off",
  }),
  flag({ key: "reply_rewrite", label: "Slack reply rewrite" }),
];

function switchFor(label: string): HTMLElement {
  return screen.getByRole("switch", { name: label });
}

function cssToken(css: string, block: string, name: string): string {
  const start = css.indexOf(block);
  const body = css.slice(start, css.indexOf("\n}", start));
  const match = new RegExp(`--${name}:\\s*([^;]+);`).exec(body);
  if (!match?.[1]) throw new Error(`missing token ${name}`);
  return match[1].trim();
}

type Rgb = [number, number, number];

function parseColor(value: string): { rgb: Rgb; alpha: number } {
  const hex = /^#([0-9a-f]{6})$/i.exec(value);
  if (hex?.[1]) {
    const n = parseInt(hex[1], 16);
    return { rgb: [(n >> 16) & 255, (n >> 8) & 255, n & 255], alpha: 1 };
  }
  const rgba = /^rgba\(([^)]+)\)$/.exec(value);
  if (rgba?.[1]) {
    const parts = rgba[1].split(",").map((part) => Number(part.trim()));
    return { rgb: [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0], alpha: parts[3] ?? 1 };
  }
  throw new Error(`unsupported colour ${value}`);
}

function over(foreground: string, background: Rgb): Rgb {
  const fg = parseColor(foreground);
  return fg.rgb.map(
    (channel, index) => fg.alpha * channel + (1 - fg.alpha) * (background[index] ?? 0)
  ) as Rgb;
}

function luminance([r, g, b]: Rgb): number {
  const [R, G, B] = [r, g, b].map((channel) => {
    const c = channel / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * (R ?? 0) + 0.7152 * (G ?? 0) + 0.0722 * (B ?? 0);
}

function contrast(a: Rgb, b: Rgb): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return ((light ?? 0) + 0.05) / ((dark ?? 0) + 0.05);
}

const CSS = readFileSync(resolve(__dirname, "../../app/globals.css"), "utf8");

function surfaces(block: string) {
  const background = parseColor(cssToken(CSS, block, "background")).rgb;
  const card = over(cssToken(CSS, block, "card"), background);
  return {
    card,
    highBadge: over(cssToken(CSS, block, "destructive-muted"), card),
    foreground: parseColor(cssToken(CSS, block, "foreground")).rgb,
    trackOff: parseColor(cssToken(CSS, block, "muted-foreground")).rgb,
  };
}

describe("FeatureFlagsSettings", () => {
  beforeEach(() => {
    state.data = { flags: FLAGS };
    state.error = undefined;
    state.loading = false;
    state.canManage = true;
    state.mutate.mockReset();
    state.toastError.mockReset();
    state.toastSuccess.mockReset();
    state.fetch.mockReset();
    state.fetch.mockResolvedValue(new Response(JSON.stringify({ flag: {} }), { status: 200 }));
  });

  afterEach(() => {
    cleanup();
  });

  it("shows each flag with its risk, state, and why it is set", () => {
    render(<FeatureFlagsSettings />);

    expect(screen.getByText("Pull request merging")).toBeInTheDocument();
    expect(screen.getAllByText("High risk")).toHaveLength(2);
    expect(
      screen.getByText(/Set in engine settings · Last changed .+ by user owner-1/)
    ).toBeInTheDocument();
    expect(screen.getByText("Note: <b>release</b> window")).toBeInTheDocument();
    expect(document.querySelector("b")).toBeNull();
    expect(switchFor("Pull request merging")).toBeChecked();
  });

  it("names the environment variable that locks a flag off, and disables its switch", () => {
    render(<FeatureFlagsSettings />);

    expect(
      screen.getByText("Locked off by PIT_JUDGE_ENABLED=off in the environment", { exact: false })
    ).toBeInTheDocument();
    expect(switchFor("Intent judge")).toBeDisabled();
  });

  it("makes every switch read-only for a role without feature_flags.manage, and names the read-only text", () => {
    state.canManage = false;
    render(<FeatureFlagsSettings />);

    expect(screen.getByText(/Read-only/)).toBeInTheDocument();
    const readOnly = switchFor("Slack reply rewrite");
    expect(readOnly).toBeDisabled();
    expect(readOnly.getAttribute("aria-describedby")).toContain("feature-flags-read-only");
    expect(switchFor("Pull request merging")).toBeDisabled();
  });

  it("changes a standard-risk flag straight away", async () => {
    const user = userEvent.setup();
    render(<FeatureFlagsSettings />);

    await user.click(switchFor("Slack reply rewrite"));

    await waitFor(() => expect(state.fetch).toHaveBeenCalledTimes(1));
    const [url, init] = state.fetch.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/feature-flags/reply_rewrite");
    expect(init.method).toBe("PUT");
    expect(JSON.parse(String(init.body))).toEqual({ enabled: true });
  });

  it("opens a confirm dialog named after the action for a high-risk flag and sends the key as confirm", async () => {
    const user = userEvent.setup();
    state.data = { flags: [FLAGS[0], FLAGS[2]] };
    render(<FeatureFlagsSettings />);

    await user.click(switchFor("Pull request merging"));

    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByText("Turn off pull request merging?")).toBeInTheDocument();
    expect(within(dialog).getByText(/takes effect within 30 seconds/)).toBeInTheDocument();
    expect(state.fetch).not.toHaveBeenCalled();

    await user.click(within(dialog).getByRole("button", { name: "Turn off pull request merging" }));

    await waitFor(() => expect(state.fetch).toHaveBeenCalledTimes(1));
    const [, init] = state.fetch.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({ enabled: false, confirm: "merge_enabled" });
  });

  it("says Turn on for an off high-risk flag", async () => {
    const user = userEvent.setup();
    state.data = {
      flags: [{ ...FLAGS[1], enabled: false, source: "env-default", label: "Intent judge" }],
    };
    render(<FeatureFlagsSettings />);

    await user.click(switchFor("Intent judge"));

    expect(await screen.findByText("Turn on intent judge?")).toBeInTheDocument();
  });

  it("cancels a high-risk change without writing", async () => {
    const user = userEvent.setup();
    state.data = { flags: [FLAGS[0]] };
    render(<FeatureFlagsSettings />);

    await user.click(switchFor("Pull request merging"));
    const dialog = await screen.findByRole("alertdialog");
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));

    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    expect(state.fetch).not.toHaveBeenCalled();
  });

  it("returns focus to the switch that opened the dialog after Cancel", async () => {
    const user = userEvent.setup();
    state.data = { flags: [FLAGS[0]] };
    render(<FeatureFlagsSettings />);

    await user.click(switchFor("Pull request merging"));
    const dialog = await screen.findByRole("alertdialog");
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));

    await waitFor(() => expect(switchFor("Pull request merging")).toHaveFocus());
  });

  it("returns focus to the switch after Escape", async () => {
    const user = userEvent.setup();
    state.data = { flags: [FLAGS[0]] };
    render(<FeatureFlagsSettings />);

    await user.click(switchFor("Pull request merging"));
    await screen.findByRole("alertdialog");
    await user.keyboard("{Escape}");

    await waitFor(() => expect(switchFor("Pull request merging")).toHaveFocus());
  });

  it("returns focus to the switch after Confirm", async () => {
    const user = userEvent.setup();
    state.data = { flags: [FLAGS[0]] };
    render(<FeatureFlagsSettings />);

    await user.click(switchFor("Pull request merging"));
    const dialog = await screen.findByRole("alertdialog");
    await user.click(within(dialog).getByRole("button", { name: "Turn off pull request merging" }));

    await waitFor(() => expect(switchFor("Pull request merging")).toHaveFocus());
  });

  it("shows Saving... while a confirmed change is in flight", async () => {
    const user = userEvent.setup();
    let finish: (response: Response) => void = () => undefined;
    state.fetch.mockReturnValue(
      new Promise<Response>((resolve) => {
        finish = resolve;
      })
    );
    state.data = { flags: [FLAGS[0]] };
    render(<FeatureFlagsSettings />);

    await user.click(switchFor("Pull request merging"));
    const dialog = await screen.findByRole("alertdialog");
    await user.click(within(dialog).getByRole("button", { name: "Turn off pull request merging" }));

    expect(await screen.findByRole("button", { name: "Saving..." })).toBeInTheDocument();
    finish(new Response(JSON.stringify({ flag: {} }), { status: 200 }));
    await waitFor(() => expect(state.fetch).toHaveBeenCalledTimes(1));
  });

  it("ignores a second toggle while a write is pending", async () => {
    const user = userEvent.setup();
    state.fetch.mockReturnValue(new Promise<Response>(() => undefined));
    render(<FeatureFlagsSettings />);

    await user.click(switchFor("Slack reply rewrite"));
    await user.click(switchFor("Slack reply rewrite"));

    expect(state.fetch).toHaveBeenCalledTimes(1);
  });

  it("refetches after a failed write and shows the server's reason", async () => {
    const user = userEvent.setup();
    state.fetch.mockResolvedValue(
      new Response(JSON.stringify({ error: "Too many feature flag changes" }), { status: 429 })
    );
    render(<FeatureFlagsSettings />);

    await user.click(switchFor("Slack reply rewrite"));

    await waitFor(() =>
      expect(state.toastError).toHaveBeenCalledWith("Too many feature flag changes")
    );
    expect(state.mutate).toHaveBeenCalledWith("/api/feature-flags");
  });

  it("refetches the list from the Refresh button", async () => {
    const user = userEvent.setup();
    render(<FeatureFlagsSettings />);

    await user.click(screen.getByRole("button", { name: "Refresh" }));

    expect(state.mutate).toHaveBeenCalledWith("/api/feature-flags");
  });

  it("shows an error state when the list cannot load", () => {
    state.data = undefined;
    state.error = new Error("down");
    render(<FeatureFlagsSettings />);

    expect(screen.getByRole("alert")).toHaveTextContent("Unable to load feature flags");
  });

  it("shows a loading skeleton while the list loads", () => {
    state.data = undefined;
    state.loading = true;
    const { container } = render(<FeatureFlagsSettings />);

    expect(screen.queryByRole("switch")).not.toBeInTheDocument();
    expect(container.firstChild).not.toBeNull();
  });

  it("gives each switch a 44 pixel hit area and a reduced-motion thumb", () => {
    render(<FeatureFlagsSettings />);

    const toggle = switchFor("Slack reply rewrite");
    expect(toggle.className).toContain("before:-inset-3");
    expect(toggle.querySelector("span")?.className).toContain("motion-reduce:transition-none");
  });

  it("disables the dialog and overlay animations under reduced motion with important guards", async () => {
    const user = userEvent.setup();
    state.data = { flags: [FLAGS[0]] };
    render(<FeatureFlagsSettings />);

    await user.click(switchFor("Pull request merging"));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog.className).toContain("motion-reduce:!animate-none");
    const overlay = Array.from(document.querySelectorAll("div")).find((element) =>
      element.className.includes("bg-overlay")
    );
    expect(overlay?.className).toContain("motion-reduce:!animate-none");
  });

  it("truncates a note over 200 characters with a visible ellipsis", () => {
    expect(truncateNote("x".repeat(250))).toBe(`${"x".repeat(199)}…`);
    expect(truncateNote("short")).toBe("short");
  });

  it("keeps the high-risk badge and off track above their contrast floors in light and dark modes", () => {
    const light = surfaces(":root.light {");
    expect(contrast(light.foreground, light.highBadge)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(light.trackOff, light.card)).toBeGreaterThanOrEqual(3);

    const dark = surfaces(".dark {");
    expect(contrast(dark.foreground, dark.highBadge)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(dark.trackOff, dark.card)).toBeGreaterThanOrEqual(3);
  });
});

describe("deniedSettingsCategoryLabel", () => {
  it("names the feature flags tab for a user without feature_flags.read", () => {
    expect(deniedSettingsCategoryLabel("feature-flags", () => false)).toBe("Feature flags");
  });

  it("returns null for a viewable, unknown, or absent tab", () => {
    expect(deniedSettingsCategoryLabel("feature-flags", () => true)).toBeNull();
    expect(deniedSettingsCategoryLabel("not-a-tab", () => false)).toBeNull();
    expect(deniedSettingsCategoryLabel(null, () => false)).toBeNull();
  });
});

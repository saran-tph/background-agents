"use client";

import { useRef, useState } from "react";
import useSWR, { mutate } from "swr";
import { toast } from "sonner";
import type { FeatureFlagListResponse, FeatureFlagState } from "@open-inspect/shared/feature-flags";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Switch } from "@/components/ui/switch";
import { browserApiFetch } from "@/lib/browser-api-fetch";
import { formatRelativeTime } from "@/lib/time";
import { useCurrentUserAuthorization } from "@/hooks/use-current-user-authorization";
import { IntegrationSettingsSkeleton } from "./integrations/integration-settings-skeleton";
import { SettingsCardSection } from "./settings-card-section";

const FEATURE_FLAGS_KEY = "/api/feature-flags";
const READ_ONLY_TEXT_ID = "feature-flags-read-only";
const NOTE_DISPLAY_MAX = 200;

const SOURCE_LABEL: Record<Exclude<FeatureFlagState["source"], "env-off">, string> = {
  override: "Set in engine settings",
  "env-default": "Environment default",
  "stale-override": "Set in engine settings (last known value, settings unreadable)",
  "fail-closed": "Off until engine settings can be read",
};

interface PendingChange {
  flag: FeatureFlagState;
  enabled: boolean;
}

function isFeatureFlagListResponse(value: unknown): value is FeatureFlagListResponse {
  return (
    typeof value === "object" && value !== null && "flags" in value && Array.isArray(value.flags)
  );
}

function lowerFirst(text: string): string {
  return text.charAt(0).toLowerCase() + text.slice(1);
}

function switchIdOf(key: FeatureFlagState["key"]): string {
  return `feature-flag-switch-${key}`;
}

export function truncateNote(note: string): string {
  return note.length > NOTE_DISPLAY_MAX ? `${note.slice(0, NOTE_DISPLAY_MAX - 1)}…` : note;
}

async function errorMessageOf(response: Response): Promise<string> {
  const fallback = `Request failed with status ${response.status}`;
  try {
    const body: unknown = await response.json();
    if (
      typeof body === "object" &&
      body !== null &&
      "error" in body &&
      typeof body.error === "string"
    ) {
      return body.error;
    }
  } catch {
    return fallback;
  }
  return fallback;
}

function FlagCard({
  flag,
  canManage,
  disabled,
  onRequestChange,
}: {
  flag: FeatureFlagState;
  canManage: boolean;
  disabled: boolean;
  onRequestChange: (change: PendingChange) => void;
}) {
  const headingId = `feature-flag-${flag.key}`;
  const sourceId = `${headingId}-source`;
  const sourceText =
    flag.source === "env-off"
      ? `Locked off by ${flag.envVar}=off in the environment`
      : SOURCE_LABEL[flag.source];
  const changedLine =
    flag.changedAt === null
      ? "Never changed in engine settings"
      : `Last changed ${formatRelativeTime(flag.changedAt)}${flag.changedBy ? ` by user ${flag.changedBy.slice(0, 8)}` : ""}`;
  const describedBy = [sourceId, canManage ? null : READ_ONLY_TEXT_ID].filter(Boolean).join(" ");

  return (
    <li className="border border-border rounded-md p-4 flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <h3 id={headingId} className="text-sm font-medium text-foreground">
            {flag.label}
          </h3>
          {flag.risk === "high" ? (
            <Badge
              variant="default"
              className="border border-destructive-border bg-destructive-muted text-foreground"
            >
              High risk
            </Badge>
          ) : (
            <Badge variant="default">Standard</Badge>
          )}
        </div>
        <p className="text-sm text-muted-foreground">{flag.description}</p>
        <p id={sourceId} className="text-xs text-muted-foreground">
          {sourceText} · {changedLine}
        </p>
        <p className="text-xs text-muted-foreground">Consumer: {flag.consumer}</p>
        {flag.note ? (
          <p className="text-xs text-muted-foreground break-words">
            Note: {truncateNote(flag.note)}
          </p>
        ) : null}
      </div>
      <div className="flex items-center gap-3 sm:shrink-0">
        <span className="text-sm text-foreground" aria-live="polite">
          {flag.enabled ? "On" : "Off"}
        </span>
        <Switch
          id={switchIdOf(flag.key)}
          aria-labelledby={headingId}
          aria-describedby={describedBy}
          checked={flag.enabled}
          disabled={disabled}
          onCheckedChange={(enabled) => onRequestChange({ flag, enabled })}
          className="relative before:absolute before:-inset-3 before:content-[''] data-[state=unchecked]:border-muted-foreground data-[state=unchecked]:bg-muted-foreground"
        />
      </div>
    </li>
  );
}

export function FeatureFlagsSettings() {
  const { hasPermission } = useCurrentUserAuthorization();
  const canManage = hasPermission("feature_flags.manage");
  const { data, error, isLoading } = useSWR<unknown>(FEATURE_FLAGS_KEY);
  const [pending, setPending] = useState<PendingChange | null>(null);
  const [saving, setSaving] = useState(false);
  const writeInFlight = useRef(false);
  const returnFocusKey = useRef<FeatureFlagState["key"] | null>(null);

  if (isLoading) return <IntegrationSettingsSkeleton />;

  if (error || !isFeatureFlagListResponse(data)) {
    return (
      <div role="alert" className="border border-destructive/40 rounded-md p-5 text-sm">
        Unable to load feature flags. Refresh the page to try again.
      </div>
    );
  }

  async function apply(change: PendingChange, confirm: string | undefined) {
    if (writeInFlight.current) return;
    writeInFlight.current = true;
    setSaving(true);
    try {
      const response = await browserApiFetch(
        `/api/feature-flags/${encodeURIComponent(change.flag.key)}`,
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            enabled: change.enabled,
            ...(confirm !== undefined ? { confirm } : {}),
          }),
        }
      );
      if (!response.ok) {
        toast.error(
          response.status === 409
            ? "Confirm the change before it is applied."
            : await errorMessageOf(response)
        );
        await mutate(FEATURE_FLAGS_KEY);
        return;
      }
      await mutate(FEATURE_FLAGS_KEY);
      toast.success(
        `${change.flag.label} turned ${change.enabled ? "on" : "off"}. Takes effect within 30 seconds.`
      );
    } catch {
      toast.error("Could not change the feature flag. Try again.");
      await mutate(FEATURE_FLAGS_KEY);
    } finally {
      writeInFlight.current = false;
      setSaving(false);
      setPending(null);
    }
  }

  function requestChange(change: PendingChange) {
    if (writeInFlight.current) return;
    if (change.flag.risk === "high") {
      returnFocusKey.current = change.flag.key;
      setPending(change);
      return;
    }
    void apply(change, undefined);
  }

  function returnFocus() {
    const key = returnFocusKey.current;
    if (key === null) return;
    document.getElementById(switchIdOf(key))?.focus();
  }

  const verb = pending?.enabled ? "on" : "off";
  const action = pending ? `Turn ${verb} ${lowerFirst(pending.flag.label)}` : "";

  return (
    <div>
      <div className="mb-1 flex items-center justify-between gap-3">
        <h2 className="text-xl font-semibold text-foreground">Feature flags</h2>
        <Button variant="outline" size="sm" onClick={() => void mutate(FEATURE_FLAGS_KEY)}>
          Refresh
        </Button>
      </div>
      <p className="text-sm text-muted-foreground mb-6">
        Switch built engine features on or off without a deploy. Changes take effect within 30
        seconds on every instance.
      </p>
      {canManage ? null : (
        <p id={READ_ONLY_TEXT_ID} className="text-sm text-muted-foreground mb-4">
          Read-only. Only the workspace Owner can change feature flags.
        </p>
      )}
      <SettingsCardSection title="Engine features" description="Each switch is one built feature.">
        <ul className="space-y-3" aria-label="Feature flags">
          {data.flags.map((flag) => (
            <FlagCard
              key={flag.key}
              flag={flag}
              canManage={canManage}
              disabled={!canManage || flag.source === "env-off" || saving}
              onRequestChange={requestChange}
            />
          ))}
        </ul>
      </SettingsCardSection>

      <AlertDialog
        open={pending !== null}
        onOpenChange={(open) => {
          if (!open) setPending(null);
        }}
      >
        <AlertDialogContent
          className="motion-reduce:!animate-none"
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            returnFocus();
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>{pending ? `${action}?` : ""}</AlertDialogTitle>
            <AlertDialogDescription>
              {pending?.flag.description} This is a high-risk change. It takes effect within 30
              seconds.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={saving}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={saving || pending === null}
              onClick={(event) => {
                event.preventDefault();
                if (pending) void apply(pending, pending.flag.key);
              }}
            >
              {saving ? "Saving..." : action}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

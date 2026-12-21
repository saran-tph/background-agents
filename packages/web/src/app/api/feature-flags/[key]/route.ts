import { settingsProxy } from "@/lib/settings-proxy";

export const { PUT } = settingsProxy<{ key: string }>(
  ({ key }) => `/feature-flags/${encodeURIComponent(key)}`,
  "change feature flag"
);

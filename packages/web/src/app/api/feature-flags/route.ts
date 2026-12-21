import { settingsProxy } from "@/lib/settings-proxy";

export const { GET } = settingsProxy(() => "/feature-flags", "feature flags");

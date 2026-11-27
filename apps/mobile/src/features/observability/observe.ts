import { Observe } from "expo-observe";

// Crash reporting is permanently disabled in this custom build.
export const crashReportingAvailable = false;

export async function setCrashReportsEnabled(_enabled: boolean) {
  Observe.configure({ dispatchingEnabled: false });
}

void setCrashReportsEnabled(false);

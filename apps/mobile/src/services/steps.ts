/**
 * Step counting — web / default implementation.
 *
 * The real work happens in `steps.native.ts`, which Metro picks on device.
 * Keeping this file as the TypeScript entry point means every caller sees the
 * same signatures on every platform.
 */

export type StepSource = 'pedometer' | 'health_connect';

export interface DailySteps {
  /** YYYY-MM-DD in the device's local timezone */
  dayKey: string;
  steps: number;
  source: StepSource;
}

export type StepAvailability =
  | {
      available: true;
      source: StepSource;
      /** Android foreground-only counting */
      approximate: boolean;
      /** why it is only approximate, when something the user can do would fix it */
      upgrade?: 'play-services';
      /**
       * Android: Health Connect is granted but nothing writes steps into it
       * (it ships with Android 14+), so the phone's own count is the source
       */
      hcEmpty?: true;
    }
  | { available: false; reason: 'web' | 'no-sensor' | 'denied' | 'health-connect-missing' | 'error'; detail?: string };

export async function getStepAvailability(): Promise<StepAvailability> {
  return { available: false, reason: 'web' };
}

export async function requestStepPermission(): Promise<boolean> {
  return false;
}

/**
 * What Ayarlar still has to ask for, read without asking: 'steps' while
 * nothing on the phone counts for us, 'health-connect' when the phone counts
 * but its Health Connect (a watch's steps) is not connected, null when there
 * is nothing left to grant.
 */
export type StepPermissionToAsk = 'steps' | 'health-connect' | null;

export async function stepPermissionToAsk(): Promise<StepPermissionToAsk> {
  return null;
}

export async function getDailySteps(_days: number): Promise<DailySteps[]> {
  return [];
}

export async function getTodaySteps(): Promise<number | null> {
  return null;
}

/** Android-only: Health Connect is read for steps, but not while the app is closed. */
export async function healthConnectBackgroundMissing(): Promise<boolean> {
  return false;
}

/** Android-only: asks Health Connect to let the background task read steps too. */
export async function requestHealthConnectBackground(): Promise<boolean> {
  return false;
}

/** Android-only: opens the Health Connect app so the user can grant access. */
export async function openHealthConnectSettingsIfPossible(): Promise<boolean> {
  return false;
}

/** Starts the Android foreground step accumulator; a no-op elsewhere. */
export function startForegroundStepTracking(): () => void {
  return () => {};
}

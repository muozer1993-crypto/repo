import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';

/**
 * Small key/value layer. The auth token goes into the keychain on device;
 * everything else (and everything on web) uses AsyncStorage.
 */

const SECURE_KEYS = new Set(['koydum.token']);

function canUseSecureStore(key: string): boolean {
  return Platform.OS !== 'web' && SECURE_KEYS.has(key);
}

export async function getItem(key: string): Promise<string | null> {
  try {
    if (canUseSecureStore(key)) {
      const value = await SecureStore.getItemAsync(key.replace(/\./g, '_'));
      if (value !== null) return value;
      // fall through: value may predate the secure-store migration
    }
    return await AsyncStorage.getItem(key);
  } catch {
    return null;
  }
}

export async function setItem(key: string, value: string): Promise<void> {
  try {
    if (canUseSecureStore(key)) {
      await SecureStore.setItemAsync(key.replace(/\./g, '_'), value);
      // keep a copy out of AsyncStorage so the token only lives in the keychain
      await AsyncStorage.removeItem(key);
      return;
    }
    await AsyncStorage.setItem(key, value);
  } catch {
    // storage is best-effort: a failure here must never crash the app
  }
}

export async function removeItem(key: string): Promise<void> {
  try {
    if (canUseSecureStore(key)) {
      await SecureStore.deleteItemAsync(key.replace(/\./g, '_'));
    }
    await AsyncStorage.removeItem(key);
  } catch {
    // ignore
  }
}

export async function getJson<T>(key: string): Promise<T | null> {
  const raw = await getItem(key);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export async function setJson(key: string, value: unknown): Promise<void> {
  await setItem(key, JSON.stringify(value));
}

export const StorageKeys = {
  token: 'koydum.token',
  me: 'koydum.me',
  serverUrl: 'koydum.serverUrl',
  pushToken: 'koydum.pushToken',
  stepCache: 'koydum.stepCache',
  focusSession: 'koydum.focusSession',
  lastInboxId: 'koydum.lastInboxId',
  /** inbox ids already shown as a notification or toast (see inboxNotifier) */
  deliveredInboxIds: 'koydum.deliveredInboxIds',
  /** an invite link opened before the reader had an account here */
  pendingInvite: 'koydum.pendingInvite',
  /** the "yeni sürüm var" card the reader closed, by version */
  dismissedUpdate: 'koydum.dismissedUpdate',
  /** local day key of the first successful Play services step subscription */
  stepRecordingSince: 'koydum.stepRecordingSince',
  /** when the stored token was last issued or renewed (see services/session) */
  tokenRenewedAt: 'koydum.tokenRenewedAt',
  /** /health's serverId of the server this session belongs to (see services/serverMove) */
  serverId: 'koydum.serverId',
  /** '1' when Ayarlar switched off the phone's own deadline alerts (see services/reminders) */
  deviceRemindersOff: 'koydum.deviceRemindersOff',
  /** why this phone's last push registration got no token, e.g. 'no-fcm' (written by NotificationBridge) */
  pushReason: 'koydum.pushReason',
  /** '1' once the home screen's battery card was closed (see components/BatteryBanner) */
  dismissedBatteryCard: 'koydum.dismissedBatteryCard',
  /** '1' once the home screen's "bildirim izni kapalı" card was closed (see components/PermissionBanner) */
  dismissedNotifCard: 'koydum.dismissedNotifCard',
  /** the last detail of each running check-in çelınc, for one account (see services/savedDetails) */
  savedDetails: 'koydum.savedDetails',
  /** the pokes a reader asked for ("Yarın 06.45’te dürt beni"), each with its account (see services/tomorrowPoke) */
  askedPokes: 'koydum.askedPokes',
  /**
   * '1' once this install has shown the notification permission dialog. Kept on
   * logout: the permission belongs to the phone, not the account.
   */
  notifAsked: 'koydum.notifAsked',
  /**
   * A logout's DELETE /me/push-token that did not reach the server, with the
   * session it was for, sent again until it does (see services/pushClear).
   * Kept on logout, dropped by the next sign-in.
   */
  pendingPushClear: 'koydum.pendingPushClear',
} as const;

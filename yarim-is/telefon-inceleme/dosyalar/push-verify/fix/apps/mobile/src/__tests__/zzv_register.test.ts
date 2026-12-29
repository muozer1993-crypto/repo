/**
 * Verifier probe A: the REAL services/notifications.ts and services/expoNotifications.ts,
 * the REAL expo-notifications JS (getExpoPushTokenAsync.js, getDevicePushTokenAsync.js),
 * on Android, with only the native modules stubbed. The native token call rejects with
 * the sentence PushTokenModule.kt builds when FirebaseMessaging.getInstance() throws.
 */
jest.mock('react-native/Libraries/Utilities/Platform', () => ({
  __esModule: true,
  default: { OS: 'android', Version: 34, select: (o: Record<string, unknown>) => o.android ?? o.default },
}));
jest.mock('expo-device', () => ({ isDevice: true }));
// the APK embeds app.json, extra.eas.projectId included
jest.mock('expo-constants', () => ({
  __esModule: true,
  default: {
    expoConfig: { extra: { eas: { projectId: '00000000-0000-4000-8000-000000000000' } } },
    easConfig: null,
    appOwnership: null,
  },
}));
// a standalone APK: the ExpoGo native module is not there (jest's preset hands out a stub for it)
jest.mock('expo', () => ({
  ...(jest.requireActual('expo') as object),
  isRunningInExpoGo: () => false,
}));

const mockNativeToken = jest.fn();
/**
 * The native module itself, under the name both the library's wrapper
 * (PushTokenManager.native.js) and any direct lookup ask for.
 */
function installNativeTokenModule(): void {
  const expoGlobal = (globalThis as unknown as { expo: { modules: Record<string, unknown> } }).expo;
  expoGlobal.modules.ExpoPushTokenManager = {
    getDevicePushTokenAsync: (...args: unknown[]) => mockNativeToken(...args),
    unregisterForNotificationsAsync: async () => {},
    addListener: () => ({ remove: () => {} }),
    removeListeners: () => {},
  };
}

// the later steps of getExpoPushTokenAsync, so that a device token can become an Expo token here
jest.mock('expo-notifications/build/ServerRegistrationModule', () => ({
  __esModule: true,
  default: {
    getInstallationIdAsync: async () => 'INSTALLATION-ID',
    getRegistrationInfoAsync: async () => null,
    setRegistrationInfoAsync: async () => {},
  },
}));
jest.mock('expo-application', () => ({
  applicationId: 'com.koydum.app',
  getIosPushNotificationServiceEnvironmentAsync: async () => null,
}));
const mockFetch = jest.fn(async (_url: string, _init?: { body?: string }) => ({
  ok: true,
  status: 200,
  statusText: 'OK',
  json: async () => ({ data: { expoPushToken: 'ExponentPushToken[probe]' } }),
  text: async () => '',
}));
(globalThis as unknown as { fetch: unknown }).fetch = mockFetch;

type Answer = { status: string; canAskAgain: boolean; granted: boolean; expires: string };
const GRANTED: Answer = { status: 'granted', canAskAgain: true, granted: true, expires: 'never' };
const DENIED_ASKABLE: Answer = { status: 'denied', canAskAgain: true, granted: false, expires: 'never' };
const DENIED_FOR_GOOD: Answer = { status: 'denied', canAskAgain: false, granted: false, expires: 'never' };

const mockPermissions = {
  getPermissionsAsync: jest.fn(async (): Promise<Answer> => GRANTED),
  requestPermissionsAsync: jest.fn(async (): Promise<Answer> => GRANTED),
};
jest.mock('expo-notifications/build/NotificationPermissionsModule', () => ({
  __esModule: true,
  default: {
    getPermissionsAsync: (...args: unknown[]) => (mockPermissions.getPermissionsAsync as jest.Mock)(...args),
    requestPermissionsAsync: (...args: unknown[]) => (mockPermissions.requestPermissionsAsync as jest.Mock)(...args),
  },
}));

const KOTLIN_NO_FIREBASE =
  'Unable to get Firebase Messaging instance. Did you configure `googleServicesFile` path in app config? ' +
  'Make sure to complete the guide at https://docs.expo.dev/push-notifications/fcm-credentials/ : ' +
  'Default FirebaseApp is not initialized in this process com.koydum.app. Make sure to call FirebaseApp.initializeApp(Context) first.';

function rejection(message: string): Error {
  const error = new Error(message) as Error & { code: string };
  error.code = 'E_REGISTRATION_FAILED';
  return error;
}

const rows: string[] = [];
afterAll(() => {
  // eslint-disable-next-line no-console
  console.log(rows.join('\n'));
});

beforeEach(() => {
  jest.resetModules();
  mockNativeToken.mockReset();
  mockPermissions.getPermissionsAsync.mockReset().mockResolvedValue(GRANTED);
  mockPermissions.requestPermissionsAsync.mockReset().mockResolvedValue(GRANTED);
});

const load = () => {
  installNativeTokenModule();
  const service = require('@/services/notifications') as typeof import('@/services/notifications');
  // loading expo puts its own fetch on the global; ours goes on after it
  require('expo');
  require('expo-notifications');
  Object.defineProperty(globalThis, 'fetch', { value: mockFetch, configurable: true, writable: true });
  return service;
};

describe('registerForPush on an Android build without Firebase (real service, real library JS)', () => {
  it('permission granted: no-fcm on every call, look or tap, and the native call is made once', async () => {
    mockNativeToken.mockImplementation(() => Promise.reject(rejection(KOTLIN_NO_FIREBASE)));
    const { registerForPush } = load();
    const look1 = await registerForPush({ askAgain: false });
    const tap1 = await registerForPush();
    const tap2 = await registerForPush();
    const look2 = await registerForPush({ askAgain: false });
    rows.push(`granted look1=${JSON.stringify(look1)}`);
    rows.push(`granted tap1 =${JSON.stringify(tap1)}`);
    rows.push(`granted tap2 =${JSON.stringify(tap2)}`);
    rows.push(`granted look2=${JSON.stringify(look2)}`);
    rows.push(`granted native calls=${mockNativeToken.mock.calls.length} requestPermission calls=${mockPermissions.requestPermissionsAsync.mock.calls.length}`);
    for (const result of [look1, tap1, tap2, look2]) {
      expect(result).toEqual({ token: null, granted: true, reason: 'no-fcm' });
    }
    expect(mockPermissions.requestPermissionsAsync).not.toHaveBeenCalled();
  });

  it('permission refused for good: denied on a look and on a tap; a tap still calls the request', async () => {
    mockPermissions.getPermissionsAsync.mockResolvedValue(DENIED_FOR_GOOD);
    mockPermissions.requestPermissionsAsync.mockResolvedValue(DENIED_FOR_GOOD);
    mockNativeToken.mockImplementation(() => Promise.reject(rejection(KOTLIN_NO_FIREBASE)));
    const { registerForPush } = load();
    const look1 = await registerForPush({ askAgain: false });
    const look2 = await registerForPush({ askAgain: false });
    const tap = await registerForPush();
    rows.push(`refused look1=${JSON.stringify(look1)} look2=${JSON.stringify(look2)} tap=${JSON.stringify(tap)}`);
    rows.push(`refused request calls=${mockPermissions.requestPermissionsAsync.mock.calls.length} native calls=${mockNativeToken.mock.calls.length}`);
    expect(look1.reason).toBe('denied');
    expect(look2.reason).toBe('denied');
    expect(tap.reason).toBe('denied');
    expect(mockNativeToken).not.toHaveBeenCalled();
  });

  it('refused, then the tap is answered yes: no-fcm with granted true', async () => {
    mockPermissions.getPermissionsAsync.mockResolvedValue(DENIED_ASKABLE);
    mockPermissions.requestPermissionsAsync.mockResolvedValueOnce(DENIED_ASKABLE).mockResolvedValue(GRANTED);
    mockNativeToken.mockImplementation(() => Promise.reject(rejection(KOTLIN_NO_FIREBASE)));
    const { registerForPush } = load();
    const first = await registerForPush({ askAgain: false }); // the bridge asks once this run
    const look = await registerForPush({ askAgain: false }); // Ayarlar mounts: only looks
    const tap = await registerForPush(); // "Tekrar dene"
    rows.push(`askable first=${JSON.stringify(first)} look=${JSON.stringify(look)} tap=${JSON.stringify(tap)}`);
    expect(first.reason).toBe('denied');
    expect(look.reason).toBe('denied');
    expect(tap).toEqual({ token: null, granted: true, reason: 'no-fcm' });
  });

  it('a configured build whose first token fetch fails keeps handing the same failure back (library cache)', async () => {
    mockNativeToken
      .mockImplementationOnce(() => Promise.reject(rejection('Fetching the token failed: java.io.IOException: SERVICE_NOT_AVAILABLE')))
      .mockImplementation(() => Promise.resolve('fcm-device-token'));
    const { registerForPush } = load();
    const a = await registerForPush({ askAgain: false });
    const b = await registerForPush();
    const c = await registerForPush();
    rows.push(`sticky a=${JSON.stringify(a)}`);
    rows.push(`sticky b=${JSON.stringify(b)}`);
    rows.push(`sticky c=${JSON.stringify(c)}`);
    rows.push(`sticky native calls=${mockNativeToken.mock.calls.length}; exp.host requests=${mockFetch.mock.calls.length}; last body=${String(mockFetch.mock.calls.at(-1)?.[1]?.body ?? '-')}`);
    expect(a.reason).toBe('error');
  });

  it('two calls at the same moment: how many native fetches', async () => {
    // Android answers every call with its own Firebase task: all of them resolve
    const waiting: ((token: string) => void)[] = [];
    const release = (token: string) => waiting.splice(0).forEach((resolve) => resolve(token));
    mockNativeToken.mockImplementation(() => new Promise<string>((resolve) => { waiting.push(resolve); }));
    const { registerForPush } = load();
    const first = registerForPush({ askAgain: false });
    const second = registerForPush({ askAgain: false });
    await new Promise((resolve) => setTimeout(resolve, 20));
    rows.push(`overlap native calls while both are out=${mockNativeToken.mock.calls.length}`);
    release('fcm-device-token');
    const [a, b] = await Promise.all([first, second]);
    rows.push(`overlap a=${JSON.stringify(a)} b=${JSON.stringify(b)}`);
  });

  it('which messages count as no-fcm', async () => {
    const samples = [
      KOTLIN_NO_FIREBASE,
      'Default FirebaseApp is not initialized in this process com.koydum.app. Make sure to call FirebaseApp.initializeApp(Context) first.',
      'Fetching the token failed: java.io.IOException: SERVICE_NOT_AVAILABLE',
      'Fetching the token failed: java.util.concurrent.ExecutionException: java.io.IOException: java.util.concurrent.ExecutionException: java.io.IOException: Firebase Installations Service is unavailable. Please try again later.',
      'Fetching the token failed: java.io.IOException: MISSING_INSTANCEID_SERVICE',
      'Fetching the token failed. Invalid token.',
    ];
    for (const message of samples) {
      jest.resetModules();
      mockNativeToken.mockReset().mockImplementation(() => Promise.reject(rejection(message)));
      const { registerForPush } = load();
      const result = await registerForPush();
      rows.push(`classify reason=${result.reason} granted=${result.granted} <- ${message.slice(0, 90)}`);
    }
  });
});

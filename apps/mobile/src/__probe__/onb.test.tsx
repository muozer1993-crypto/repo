/**
 * Probe (not part of the repo): the app's real layouts and +not-found under
 * expo-router's ExpoRoot, leaf screens stubbed. Prints what each start URL and
 * each navigation resolves to, so the commit and its parent can be compared.
 */
import fs from 'fs';
import path from 'path';

// as expo-router/testing-library does
require('react-native-gesture-handler/jestSetup');

// the parent's Sitemap page reads window.location.origin, which this environment lacks
if (!(globalThis as any).window.location) (globalThis as any).window.location = {};

const APP_DIR = path.join(__dirname, '..', 'app');
const APP_JSON = require('../../app.json');
const OUT = process.env.PROBE_OUT ?? path.join(__dirname, 'out.json');

// what the expo-router config plugin writes into extra.router (plugin/build/withRouter.js)
const routerEntry = (APP_JSON.expo.plugins as unknown[]).find(
  (plugin) => (Array.isArray(plugin) ? plugin[0] : plugin) === 'expo-router'
);
const mockRouterConfig: Record<string, unknown> | undefined = Array.isArray(routerEntry) ? routerEntry[1] : undefined;
(globalThis as any).__probeRouterConfig = mockRouterConfig;
(globalThis as any).__probeLinkListeners = [];
(globalThis as any).__probeConnection = { online: true, checked: true, longOffline: false };

jest.mock('expo-constants', () => {
  const actual = jest.requireActual('expo-constants');
  const base = actual.default;
  const wrapped = Object.create(base);
  Object.defineProperty(wrapped, 'expoConfig', {
    get: () => ({ name: 'KOYDUM', slug: 'koydum', scheme: 'koydum', extra: { router: (globalThis as any).__probeRouterConfig } }),
  });
  return { ...actual, __esModule: true, default: wrapped };
});

jest.mock('expo-linking', () => ({
  ...jest.requireActual('expo-linking'),
  createURL: (p: string) => 'koydum://' + String(p).replace(/^\//, ''),
  resolveScheme: () => 'koydum',
  getLinkingURL: () => null,
  addEventListener: (_type: string, callback: (event: { url: string }) => void) => {
    (globalThis as any).__probeLinkListeners.push(callback);
    return {
      remove() {
        const all = (globalThis as any).__probeLinkListeners as unknown[];
        const at = all.indexOf(callback);
        if (at >= 0) all.splice(at, 1);
      },
    };
  },
}));

jest.mock('@/providers/NotificationBridge', () => ({ NotificationBridge: () => null }));
jest.mock('@/services/notifications', () => ({ registerForPush: async () => ({ token: null, granted: false, reason: 'denied' }) }));
jest.mock('@/services/steps', () => ({ requestStepPermission: async () => false }));
jest.mock('@/hooks/useConnection', () => ({ useConnection: () => (globalThis as any).__probeConnection }));
jest.mock('@/hooks/queries', () => ({
  ...jest.requireActual('@/hooks/queries'),
  useUnread: () => ({ data: { count: 0 } }),
}));

function routeKeys(dir: string, base = ''): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = base ? `${base}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...routeKeys(path.join(dir, entry.name), rel));
    else if (/\.tsx?$/.test(entry.name)) out.push(rel.replace(/\.tsx?$/, ''));
  }
  return out;
}
const REAL = new Set(['_layout', '(app)/_layout', '(auth)/_layout', '(app)/(tabs)/_layout', '+not-found', '+html', 'onboarding']);
const HAS_NOT_FOUND = routeKeys(APP_DIR).includes('+not-found');

interface Mounted {
  tree: any;
  act: (fn: () => unknown) => unknown;
  router: any;
  store: any;
  useAuth: any;
  nav: any;
  emitLink: (url: string) => Promise<void>;
  tick: (ms?: number) => void;
}

function mount(url: string, token: string | null): Mounted {
  jest.useFakeTimers();
  jest.resetModules();
  (globalThis as any).__probeLinkListeners.length = 0;
  process.env.EXPO_ROUTER_IMPORT_MODE = 'sync';
  const React = require('react');
  const { Text } = require('react-native');
  const { act, create } = require('react-test-renderer');
  const { useLocalSearchParams, router } = require('expo-router');
  const { ExpoRoot } = require('expo-router/build/ExpoRoot');
  const { store } = require('expo-router/build/global-state/router-store');
  const { useAuth } = require('@/store/auth');
  const nav = require('@/utils/navigation');

  const stub = (name: string) =>
    function Stub() {
      const params = useLocalSearchParams();
      return React.createElement(Text, null, `SCREEN ${name} ${JSON.stringify(params)}`);
    };
  const overrides = Object.fromEntries(
    routeKeys(APP_DIR)
      .filter((key) => !REAL.has(key))
      .map((key) => [key, stub(key)])
  );
  useAuth.setState({ hydrated: true, token, hydrate: async () => {} });
  // Metro's require.context, by hand: keys as Metro gives them ('./(app)/_layout.tsx'), +html left to the web page
  const keys = routeKeys(APP_DIR).filter((key) => key !== '+html');
  const context = Object.assign(
    (id: string) => {
      const key = id.replace(/^\.\//, '').replace(/\.tsx$/, '');
      return overrides[key] ? { default: overrides[key] } : require(path.join(APP_DIR, key));
    },
    { keys: () => keys.map((key) => `./${key}.tsx`), resolve: (key: string) => key, id: '0' }
  );
  let tree: any;
  act(() => {
    tree = create(React.createElement(ExpoRoot, { context, location: url }));
  });
  const emitLink = async (link: string) => {
    await act(async () => {
      for (const listener of [...(globalThis as any).__probeLinkListeners]) await listener({ url: link });
    });
  };
  const tick = (ms = 0) => {
    act(() => {
      jest.advanceTimersByTime(ms);
    });
  };
  return { tree, act, router, store, useAuth, nav, emitLink, tick };
}

/** `__root[(app)[(tabs)[index*,friends],settings*]*]`: every navigator's routes, `*` on the focused one. */
function shape(state: any): string {
  if (!state?.routes) return '';
  const index = state.index ?? state.routes.length - 1;
  return state.routes
    .map((route: any, at: number) => {
      const params = route.params && !route.state ? paramText(route.params) : '';
      return `${route.name}${params}${route.state ? `[${shape(route.state)}]` : ''}${at === index ? '*' : ''}`;
    })
    .join(',');
}
function paramText(params: Record<string, unknown>): string {
  const own = Object.entries(params).filter(([key]) => !['screen', 'params', 'initial', 'pop', 'path', 'state'].includes(key));
  const nested = typeof params.screen === 'string' ? `>${params.screen}` : '';
  return (own.length ? `(${own.map(([key, value]) => `${key}=${JSON.stringify(value)}`).join(',')})` : '') + nested;
}

/** What the reader looks at: the texts of the focused leaf, found through the state. */
function where(m: Mounted): string {
  // let the container report what the navigators made of the start state
  m.tick(0);
  const info = m.store.getRouteInfo();
  const live = m.store.navigationRef.current?.getRootState();
  return `${shape(live)}  path=${info.pathname} segments=${JSON.stringify(info.segments)}`;
}
function texts(m: Mounted): string[] {
  return m.tree.root
    .findAll((node: any) => typeof node.type === 'string' && typeof node.props.children === 'string')
    .map((node: any) => node.props.children as string);
}
function pressHome(m: Mounted): void {
  const buttons = m.tree.root.findAll(
    (node: any) => typeof node.props.onPress === 'function' && node.props.title === 'Ana ekrana dön'
  );
  if (!buttons.length) throw new Error('no "Ana ekrana dön" on screen');
  m.act(() => buttons[buttons.length - 1].props.onPress());
  m.tick(0);
  m.tick(0);
}
/** Android's back button, as fork/useBackButton.native.js handles it. */
function hardwareBack(m: Mounted): string {
  if (!m.store.navigationRef.current?.canGoBack()) return 'EXIT-APP';
  m.act(() => m.store.navigationRef.current.goBack());
  return 'went back';
}

const log: Record<string, string> = {};
const note = (key: string, value: string) => {
  log[key] = value;
};

afterAll(() => {
  fs.writeFileSync(OUT, JSON.stringify({ hasNotFound: HAS_NOT_FOUND, routerConfig: mockRouterConfig ?? null, log }, null, 1));
});


/** The parent's page: its "Go back" (views/Unmatched.js). */
function pressGoBack(m: Mounted): void {
  const links = m.tree.root.findAll(
    (node: any) => typeof node.props.onPress === 'function' && node.props.children === 'Go back'
  );
  if (!links.length) throw new Error('no "Go back" on screen');
  m.act(() => links[links.length - 1].props.onPress());
  m.tick(0);
  m.tick(0);
}

describe('a bad link over the welcome slides', () => {
  it('the way out of it', async () => {
    const m = mount('/register', null);
    // register.tsx: setOnboarding(true); await setSession(...); router.replace('/onboarding')
    m.act(() => m.useAuth.setState({ token: 'tok', onboarding: true }));
    m.act(() => m.router.replace('/onboarding'));
    m.tick(0);
    note('onboarding | 0 on the slides', where(m) + ` onboarding=${m.useAuth.getState().onboarding}`);
    note('onboarding | 0 slide texts', JSON.stringify(texts(m).slice(0, 4)));
    await m.emitLink('koydum://davet');
    m.tick(0);
    note('onboarding | 1 after the bad link', where(m) + ` onboarding=${m.useAuth.getState().onboarding}`);
    if (HAS_NOT_FOUND) pressHome(m);
    else pressGoBack(m);
    m.tick(50);
    note('onboarding | 2 after the way out', where(m) + ` onboarding=${m.useAuth.getState().onboarding}`);
    note('onboarding | 3 back', hardwareBack(m) + ' -> ' + where(m) + ` onboarding=${m.useAuth.getState().onboarding}`);
  });

  it('Android back instead', async () => {
    const m = mount('/register', null);
    m.act(() => m.useAuth.setState({ token: 'tok', onboarding: true }));
    m.act(() => m.router.replace('/onboarding'));
    m.tick(0);
    await m.emitLink('koydum://davet');
    m.tick(0);
    note('onboarding back | 1', hardwareBack(m) + ' -> ' + where(m) + ` onboarding=${m.useAuth.getState().onboarding}`);
  });
});

describe('the invite screen over the welcome slides (as it was before the commit)', () => {
  it('its "Ana ekrana dön" (davet/[code].tsx home -> leaveForTab)', async () => {
    const m = mount('/register', null);
    m.act(() => m.useAuth.setState({ token: 'tok', onboarding: true }));
    m.act(() => m.router.replace('/onboarding'));
    m.tick(0);
    await m.emitLink('koydum://davet/ABC234');
    m.tick(0);
    note('invite over slides | 1 after the link', where(m) + ` onboarding=${m.useAuth.getState().onboarding}`);
    m.act(() => m.nav.leaveForTab('/(app)/(tabs)'));
    m.tick(50);
    note('invite over slides | 2 after leaveForTab', where(m) + ` onboarding=${m.useAuth.getState().onboarding}`);
  });
});

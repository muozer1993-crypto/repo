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
const REAL = new Set(['_layout', '(app)/_layout', '(auth)/_layout', '(app)/(tabs)/_layout', '+not-found', '+html']);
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


const MORE = [
  '/login/', '/settings/', '/davet/ABC234/', '/challenge/c1/', '/challenge/c1/results/', '//', '/?x=1', '/#frag',
  '/davet/ABC234#x', '/DAVET/ABC234', '/Login', '/%20', '/davet/a%2Fb', '/davet/%20', '/user/u1', '/focus/f1', '/history',
  '/challenge/new', '/challenge/c1/entry', '/challenge/c1/taunt', '/friends', '/profile', '/challenge/new/x', '/not-found',
  '/davet/ABC234/../x', '/.', '/..', '/index.html', '/login.html', '/(auth)', '/(auth)/nope', '/(app)/(tabs)/nope',
  '/onboarding/x', '/+html', '/_layout', '/[id]', '/challenge/[id]', '/davet/[code]',
];
// warm links, as Android and iOS hand them over
const WARM = [
  'koydum://', 'koydum:///', 'koydum://nope', 'koydum:///nope', 'koydum://davet/ABC234', 'koydum:///davet/ABC234',
  'koydum://davet', 'koydum://davet/', 'koydum://davet/ABC234/', 'koydum://davet/ABC234?server=http%3A%2F%2F10.0.0.2%3A4000',
  'koydum://challenge/c1', 'koydum://settings', 'koydum://login', 'koydum://Davet/ABC234', 'koydum://davet/ABC234/x',
  'koydum://?x=1', 'koydum://expo-development-client/?url=http%3A%2F%2F10.0.0.2%3A8081', 'https://example.invalid/davet/ABC234',
  'otherapp://davet/ABC234',
];

describe.each([
  ['signed out', null],
  ['signed in', 'tok'],
] as const)('more cold starts, %s', (who, token) => {
  it.each(MORE)('%s', (url) => {
    const m = mount(url, token);
    note(`cold | ${who} | ${JSON.stringify(url)}`, where(m));
    m.act(() => m.tree.unmount());
  });
});

describe.each([
  ['signed out', null],
  ['signed in', 'tok'],
] as const)('warm links, %s', (who, token) => {
  it.each(WARM)('%s', async (url) => {
    const m = mount('/', token);
    let outcome: string;
    try {
      await m.emitLink(url);
      m.tick(0);
      outcome = where(m);
    } catch (error) {
      outcome = 'THREW ' + String((error as Error).message).slice(0, 120);
    }
    // what the reader sees, not how the two trees name it
    const shown = (() => {
      try { return JSON.stringify(texts(m).slice(0, 2)); } catch { return '?'; }
    })();
    note(`warm | ${who} | ${url}`, outcome.replace(/^__root,/, 'OUTER ') + ' shows ' + shown);
    m.act(() => m.tree.unmount());
  });
});

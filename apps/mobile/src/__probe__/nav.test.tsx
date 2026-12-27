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

const COLD = [
  '/',
  '',
  '/nope',
  '/nope/',
  '/nope?x=1',
  '/a/b/c',
  '/_sitemap',
  '/+not-found',
  '/settings',
  '/login',
  '/register',
  '/server',
  '/onboarding',
  '/davet/ABC234',
  '/davet/ABC234?server=http://10.0.0.2:4000',
  '/davet',
  '/davet/',
  '/davet/ABC234/extra',
  '/challenge',
  '/challenge/c1',
  '/challenge/c1/nope',
  '/challenge/c1/results',
  '/focus',
  '/user',
  '/inbox',
  '/index',
  '/(app)/(tabs)',
  '/(auth)/login',
  '/(app)',
  '/(tabs)',
  '/expo-development-client/?url=http%3A%2F%2F10.0.0.2%3A8081',
  '/--/nope',
];

describe.each([
  ['signed out', null],
  ['signed in', 'tok'],
] as const)('cold start, %s', (who, token) => {
  it.each(COLD)('%s', (url) => {
    const m = mount(url, token);
    note(`cold | ${who} | ${JSON.stringify(url)}`, where(m));
    m.act(() => m.tree.unmount());
  });
});

describe('the button', () => {
  it('cold, signed out: to the login, then a sign-in', () => {
    const m = mount('/nope', null);
    note('button | cold signed out | 0 start', where(m));
    if (!HAS_NOT_FOUND) return;
    note('button | cold signed out | 0 texts', JSON.stringify(texts(m)));
    pressHome(m);
    note('button | cold signed out | 1 after the button', where(m));
    note('button | cold signed out | 1 back', hardwareBack(m) + ' -> ' + where(m));
    // login.tsx: await setSession(...) then router.replace('/(app)/(tabs)')
    m.act(() => m.useAuth.setState({ token: 'tok' }));
    note('button | cold signed out | 2 token set', where(m));
    m.act(() => m.router.replace('/(app)/(tabs)'));
    m.tick(0);
    note('button | cold signed out | 3 after replace home', where(m));
    note('button | cold signed out | 3 back', hardwareBack(m) + ' -> ' + where(m));
  });

  it('cold, signed in: home', () => {
    const m = mount('/nope', 'tok');
    note('button | cold signed in | 0 start', where(m));
    if (!HAS_NOT_FOUND) return;
    note('button | cold signed in | 0 back', hardwareBack(m) + ' -> ' + where(m));
    pressHome(m);
    note('button | cold signed in | 1 after the button', where(m));
    note('button | cold signed in | 1 back', hardwareBack(m) + ' -> ' + where(m));
    // and a logout from there
    m.act(() => m.useAuth.setState({ token: null }));
    note('button | cold signed in | 2 logout', where(m));
  });

  it('warm, signed in, over a çelınc', async () => {
    const m = mount('/', 'tok');
    m.act(() => m.router.push('/challenge/c1'));
    m.tick(0);
    note('button | warm signed in | 0 on a çelınc', where(m));
    await m.emitLink('koydum://nope/x');
    m.tick(0);
    note('button | warm signed in | 1 after the link', where(m));
    if (!HAS_NOT_FOUND) return;
    pressHome(m);
    m.tick(10);
    note('button | warm signed in | 2 after the button', where(m));
    note('button | warm signed in | 2 back', hardwareBack(m) + ' -> ' + where(m));
  });

  it('warm, signed in, back instead of the button', async () => {
    const m = mount('/', 'tok');
    m.act(() => m.router.push('/challenge/c1'));
    m.tick(0);
    await m.emitLink('koydum://nope/x');
    m.tick(0);
    note('back | warm signed in | 1 after the link', where(m));
    note('back | warm signed in | 2 back', hardwareBack(m) + ' -> ' + where(m));
  });

  it('warm, signed in, two bad links in a row', async () => {
    const m = mount('/', 'tok');
    await m.emitLink('koydum://nope/x');
    m.tick(0);
    await m.emitLink('koydum://other/y?z=1');
    m.tick(0);
    note('two links | warm signed in | after both', where(m));
    if (!HAS_NOT_FOUND) return;
    pressHome(m);
    m.tick(10);
    note('two links | warm signed in | after the button', where(m));
  });

  it('warm, signed out, on the login', async () => {
    const m = mount('/', null);
    note('button | warm signed out | 0 start', where(m));
    await m.emitLink('koydum://nope/x');
    m.tick(0);
    note('button | warm signed out | 1 after the link', where(m));
    if (!HAS_NOT_FOUND) return;
    pressHome(m);
    m.tick(10);
    note('button | warm signed out | 2 after the button', where(m));
    note('button | warm signed out | 2 back', hardwareBack(m) + ' -> ' + where(m));
    note('button | warm signed out | 2 back again', hardwareBack(m) + ' -> ' + where(m));
  });

  it('warm, signed out, on the register screen', async () => {
    const m = mount('/', null);
    m.act(() => m.router.push('/(auth)/register'));
    m.tick(0);
    note('button | warm signed out register | 0 start', where(m));
    await m.emitLink('koydum://nope/x');
    m.tick(0);
    note('button | warm signed out register | 1 after the link', where(m));
    if (!HAS_NOT_FOUND) return;
    pressHome(m);
    m.tick(10);
    note('button | warm signed out register | 2 after the button', where(m));
    note('button | warm signed out register | 2 back', hardwareBack(m) + ' -> ' + where(m));
  });
});

describe('other ways off the screen', () => {
  it('cold, signed in: a notification tap, then back, then a logout', () => {
    const m = mount('/nope', 'tok');
    // NotificationBridge.openRoute: goToTab('/(app)/(tabs)/inbox')
    m.act(() => m.nav.goToTab('/(app)/(tabs)/inbox'));
    m.tick(0);
    note('tap | cold signed in | 1 goToTab inbox', where(m));
    note('tap | cold signed in | 1 back', hardwareBack(m) + ' -> ' + where(m));
  });

  it('cold, signed in: a notification for a çelınc, then a logout', () => {
    const m = mount('/nope', 'tok');
    m.act(() => m.router.navigate('/challenge/c1'));
    m.tick(0);
    note('tap2 | cold signed in | 1 navigate çelınc', where(m));
    m.act(() => m.useAuth.setState({ token: null }));
    m.tick(0);
    note('tap2 | cold signed in | 2 logout', where(m));
  });

  it('cold, signed in: the offline strip, then a logout in Ayarlar', () => {
    const m = mount('/nope', 'tok');
    m.act(() => m.router.push('/settings'));
    m.tick(0);
    note('strip | cold signed in | 1 push settings', where(m));
    m.act(() => m.useAuth.setState({ token: null }));
    m.tick(0);
    note('strip | cold signed in | 2 logout', where(m));
  });

  it('warm, signed in: the session ends (401) while the screen shows', async () => {
    const m = mount('/', 'tok');
    await m.emitLink('koydum://nope/x');
    m.tick(0);
    m.act(() => m.useAuth.setState({ token: null, sessionEnded: true }));
    m.tick(0);
    note('401 | warm signed in | after the logout', where(m));
  });

  it('warm, signed in: a notification for a çelınc while the screen shows', async () => {
    const m = mount('/', 'tok');
    await m.emitLink('koydum://nope/x');
    m.tick(0);
    m.act(() => m.router.navigate('/challenge/c1'));
    m.tick(0);
    note('tap3 | warm signed in | navigate çelınc', where(m));
    m.act(() => m.nav.goToTab('/(app)/(tabs)/inbox'));
    m.tick(0);
    note('tap3 | warm signed in | then goToTab inbox', where(m));
  });

  it('warm: a good invite link after a bad one', async () => {
    const m = mount('/', 'tok');
    await m.emitLink('koydum://nope/x');
    m.tick(0);
    await m.emitLink('koydum://davet/ABC234');
    m.tick(0);
    note('links | warm signed in | bad then invite', where(m));
  });
});

describe('the guards around it', () => {
  it('a sign-in from the login the app opened on', () => {
    const m = mount('/', null);
    note('guards | sign-in | 0', where(m));
    m.act(() => m.useAuth.setState({ token: 'tok' }));
    note('guards | sign-in | 1 token', where(m));
    m.act(() => m.router.replace('/(app)/(tabs)'));
    m.tick(0);
    note('guards | sign-in | 2 replace', where(m));
    m.act(() => m.useAuth.setState({ token: null }));
    note('guards | sign-in | 3 logout', where(m));
  });

  it('a sign-up: onboarding, then home', () => {
    const m = mount('/register', null);
    note('guards | sign-up | 0', where(m));
    m.act(() => m.useAuth.setState({ token: 'tok', onboarding: true }));
    note('guards | sign-up | 1 token', where(m));
    m.act(() => m.router.replace('/onboarding'));
    m.tick(0);
    note('guards | sign-up | 2 onboarding', where(m));
    m.act(() => m.router.replace('/(app)/(tabs)'));
    m.tick(0);
    note('guards | sign-up | 3 home', where(m));
  });

  it('a logout from Ayarlar, deep in the app', () => {
    const m = mount('/', 'tok');
    m.act(() => m.router.push('/settings'));
    m.tick(0);
    m.act(() => m.useAuth.setState({ token: null }));
    note('guards | logout from settings', where(m));
  });

  it('a dead href, signed in and out', () => {
    for (const token of ['tok', null]) {
      const m = mount('/', token);
      m.act(() => m.router.push('/no-such-screen'));
      m.tick(0);
      note(`guards | push a dead href | ${token ? 'in' : 'out'}`, where(m));
      m.act(() => m.tree.unmount());
    }
  });

  it('a guarded href while signed out, an auth href while signed in', () => {
    let m = mount('/', null);
    m.act(() => m.router.push('/settings'));
    m.tick(0);
    note('guards | signed out pushes /settings', where(m));
    m.act(() => m.router.replace('/(app)/(tabs)'));
    m.tick(0);
    note('guards | signed out replaces home', where(m));
    m.act(() => m.tree.unmount());
    m = mount('/', 'tok');
    m.act(() => m.router.replace('/(auth)/login'));
    m.tick(0);
    note('guards | signed in replaces login', where(m));
  });

  it('warm links to guarded routes', async () => {
    let m = mount('/', null);
    await m.emitLink('koydum://settings');
    m.tick(0);
    note('guards | warm link /settings signed out', where(m));
    await m.emitLink('koydum://davet/ABC234');
    m.tick(0);
    note('guards | warm link invite signed out', where(m));
    m.act(() => m.tree.unmount());
    m = mount('/', 'tok');
    await m.emitLink('koydum://login');
    m.tick(0);
    note('guards | warm link /login signed in', where(m));
    await m.emitLink('koydum://');
    m.tick(0);
    note('guards | warm link empty signed in', where(m));
    await m.emitLink('koydum://_sitemap');
    m.tick(0);
    note('guards | warm link _sitemap signed in', where(m));
  });
});

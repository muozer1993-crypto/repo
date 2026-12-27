/**
 * The screen an address that matches no route lands on (src/app/+not-found.tsx).
 * expo-router's own is in English and drawn outside the root layout.
 */
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import NotFoundScreen from '@/app/+not-found';

const mockRouter = { replace: jest.fn(), back: jest.fn(), dismissAll: jest.fn(), navigate: jest.fn() };
/** whether anything lies under the screen on the root stack, and whether the screen is the one in front */
const mockStack = { under: false, focused: true };

jest.mock('expo-router', () => ({
  router: {
    replace: (href: string) => mockRouter.replace(href),
    back: () => mockRouter.back(),
    canGoBack: () => mockStack.under,
    canDismiss: () => mockStack.under,
    dismissAll: () => mockRouter.dismissAll(),
    navigate: (href: string) => mockRouter.navigate(href),
  },
  useIsFocused: () => mockStack.focused,
}));

const mockAuth: { token: string | null; onboarding: boolean } = { token: null, onboarding: false };
jest.mock('@/store/auth', () => ({
  // the screen reads the store through the hook, leaveForTab outside React
  useAuth: Object.assign((selector: (state: typeof mockAuth) => unknown) => selector(mockAuth), {
    getState: () => mockAuth,
  }),
}));

let tree: ReactTestRenderer | null = null;

const app = () => (
  <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 47, left: 0, right: 0, bottom: 34 } }}>
    <NotFoundScreen />
  </SafeAreaProvider>
);

function render(): ReactTestRenderer {
  act(() => {
    tree = create(app());
  });
  return tree!;
}

/** The store or the stack changed under the screen: it draws again, as the hooks would have it. */
const redraw = () => act(() => tree!.update(app()));
/** The tick after: what the screen put off until the root stack had settled. */
const nextTick = () => act(() => jest.advanceTimersByTime(0));

/** Every string drawn on screen. */
const texts = (root: ReactTestRenderer) =>
  root.root.findAll((node) => typeof node.type === 'string' && typeof node.props.children === 'string').map((node) => node.props.children as string);

const goHome = (root: ReactTestRenderer) =>
  root.root.findAll((node) => typeof node.props.onPress === 'function' && node.props.title === 'Ana ekrana dön')[0]!.props.onPress();

beforeEach(() => {
  jest.useFakeTimers();
});

afterEach(() => {
  act(() => tree?.unmount());
  tree = null;
  jest.useRealTimers();
  jest.clearAllMocks();
  mockAuth.token = null;
  mockAuth.onboarding = false;
  mockStack.under = false;
  mockStack.focused = true;
});

describe('an address that leads to no screen', () => {
  it('says so in Turkish, with a way home', () => {
    const shown = texts(render());
    expect(shown).toContain('Burada bir şey yok');
    expect(shown).toContain('Bu bağlantı hiçbir ekrana çıkmıyor. Yanlış yazılmış ya da eskimiş olabilir.');
    // a Button draws its title in capitals
    expect(shown).toContain('ANA EKRANA DÖN');
  });

  it('builds the app for a signed-in reader the link started the app for', () => {
    mockAuth.token = 'tok';
    const screen = render();
    act(() => goHome(screen));
    expect(mockRouter.replace).toHaveBeenCalledWith('/(app)/(tabs)');
  });

  it('takes a signed-in reader down to the app the link came over, then home', () => {
    mockAuth.token = 'tok';
    mockStack.under = true;
    const screen = render();
    act(() => goHome(screen));
    expect(mockRouter.dismissAll).toHaveBeenCalledTimes(1);
    nextTick();
    expect(mockRouter.navigate).toHaveBeenCalledWith('/(app)/(tabs)');
    // a replace would put a second app in the link's place
    expect(mockRouter.replace).not.toHaveBeenCalled();
  });

  it('takes a signed-out reader the link started the app for to the login', () => {
    const screen = render();
    act(() => goHome(screen));
    expect(mockRouter.replace).toHaveBeenCalledWith('/(auth)/login');
    expect(mockRouter.back).not.toHaveBeenCalled();
  });

  // The link came with the app open on the login, or on a sign-up form half
  // filled in: a replace put a second login over them, and back from it showed
  // the first one again
  it('takes a signed-out reader back to what the link came over, not to a second login', () => {
    mockStack.under = true;
    const screen = render();
    act(() => goHome(screen));
    expect(mockRouter.back).toHaveBeenCalledTimes(1);
    expect(mockRouter.replace).not.toHaveBeenCalled();
  });

  // The app opened over the welcome slides left them mounted: onboarding never
  // ended, and push registration, steps and reminders stayed off until a restart
  it('only goes back down to the welcome slides when the link came over them', () => {
    mockAuth.token = 'tok';
    mockAuth.onboarding = true;
    mockStack.under = true;
    const screen = render();
    act(() => goHome(screen));
    expect(mockRouter.dismissAll).toHaveBeenCalledTimes(1);
    nextTick();
    expect(mockRouter.navigate).not.toHaveBeenCalled();
    expect(mockRouter.replace).not.toHaveBeenCalled();
  });
});

describe('an address that leads to no screen, when the session ends with it up', () => {
  // A 401 while it shows: the guard takes the app away and this screen is what
  // is left, where every other screen gives way to the login
  it('gives way to the login', () => {
    mockAuth.token = 'tok';
    render();
    mockAuth.token = null;
    redraw();
    // not in the tick the root stack is losing the app in
    expect(mockRouter.replace).not.toHaveBeenCalled();
    nextTick();
    expect(mockRouter.replace).toHaveBeenCalledTimes(1);
    expect(mockRouter.replace).toHaveBeenCalledWith('/(auth)/login');
  });

  // "Çıkış yap" in Ayarlar, which the offline strip opened over it: the screen
  // came back to the front with nobody signed in
  it('gives way once it is in front again, not from under another screen', () => {
    mockAuth.token = 'tok';
    render();
    mockStack.focused = false;
    redraw();
    mockAuth.token = null;
    redraw();
    nextTick();
    // a replace from under it would take the screen in front away instead
    expect(mockRouter.replace).not.toHaveBeenCalled();

    mockStack.focused = true;
    redraw();
    nextTick();
    expect(mockRouter.replace).toHaveBeenCalledTimes(1);
    expect(mockRouter.replace).toHaveBeenCalledWith('/(auth)/login');
  });

  it('stays for a reader who came signed out, and through a renewed token', () => {
    render();
    redraw();
    nextTick();
    expect(mockRouter.replace).not.toHaveBeenCalled();
    act(() => tree!.unmount());

    mockAuth.token = 'tok';
    render();
    // services/session swaps the token string, not the person
    mockAuth.token = 'tok-renewed';
    redraw();
    nextTick();
    expect(mockRouter.replace).not.toHaveBeenCalled();
  });

  it('does not leave for the login after it is gone', () => {
    mockAuth.token = 'tok';
    render();
    mockAuth.token = null;
    redraw();
    act(() => tree!.unmount());
    tree = null;
    nextTick();
    expect(mockRouter.replace).not.toHaveBeenCalled();
  });
});

/**
 * The screen an address that matches no route lands on (src/app/+not-found.tsx).
 * expo-router's own is in English and drawn outside the root layout.
 */
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import NotFoundScreen from '@/app/+not-found';

const mockReplace = jest.fn();
/** whether anything lies under the screen on the root stack */
const mockStack = { under: false };

jest.mock('expo-router', () => ({
  router: {
    replace: (href: string) => mockReplace(href),
    canDismiss: () => mockStack.under,
    dismissAll: jest.fn(),
    navigate: jest.fn(),
  },
}));

const mockAuth: { token: string | null } = { token: null };
jest.mock('@/store/auth', () => ({
  useAuth: (selector: (state: { token: string | null }) => unknown) => selector(mockAuth),
}));

let tree: ReactTestRenderer | null = null;

function render(): ReactTestRenderer {
  act(() => {
    tree = create(
      <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 47, left: 0, right: 0, bottom: 34 } }}>
        <NotFoundScreen />
      </SafeAreaProvider>
    );
  });
  return tree!;
}

/** Every string drawn on screen. */
const texts = (root: ReactTestRenderer) =>
  root.root.findAll((node) => typeof node.type === 'string' && typeof node.props.children === 'string').map((node) => node.props.children as string);

const goHome = (root: ReactTestRenderer) =>
  root.root.findAll((node) => typeof node.props.onPress === 'function' && node.props.title === 'Ana ekrana dön')[0]!.props.onPress();

afterEach(() => {
  act(() => tree?.unmount());
  tree = null;
  mockReplace.mockReset();
  mockAuth.token = null;
  mockStack.under = false;
});

describe('an address that leads to no screen', () => {
  it('says so in Turkish, with a way home', () => {
    const shown = texts(render());
    expect(shown).toContain('Burada bir şey yok');
    expect(shown).toContain('Bu bağlantı hiçbir ekrana çıkmıyor. Yanlış yazılmış ya da eskimiş olabilir.');
    // a Button draws its title in capitals
    expect(shown).toContain('ANA EKRANA DÖN');
  });

  it('takes a signed-in reader to the home tab', () => {
    mockAuth.token = 'tok';
    const screen = render();
    act(() => goHome(screen));
    expect(mockReplace).toHaveBeenCalledWith('/(app)/(tabs)');
  });

  it('takes a signed-out reader to the login', () => {
    const screen = render();
    act(() => goHome(screen));
    expect(mockReplace).toHaveBeenCalledWith('/(auth)/login');
  });
});

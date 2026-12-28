/**
 * The tab bar to a screen reader. The unread count is drawn inside the inbox
 * tab's icon, and on iOS the library names a tab "<label>, tab, N of 4" unless
 * the tab names itself: VoiceOver read "Gelen, tab, 3 of 4", in English and
 * without the 3 on the badge. iOS draws a tab as a plain button, so that name
 * was also the only thing saying it is a tab and which of the four.
 */
import { ExpoRoot } from 'expo-router/build/ExpoRoot';
import { getMockContext } from 'expo-router/build/testing-library/mock-config';
import { Platform } from 'react-native';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';

import TabsLayout from '@/app/(app)/(tabs)/_layout';

require('expo-router/build/testing-library/mocks');

/** What GET /me/inbox/unread answered last. */
const mockUnread = { count: 0 };

/** The friends GET /friends answered last: the "+" reads whether there is anybody to challenge. */
const mockFriends: { list: { id: string }[] } = { list: [{ id: 'u2' }] };

/** What the "+" said when it sent the reader to Kankalar instead. */
const mockToast = jest.fn();

jest.mock('@/hooks/queries', () => ({
  useUnread: () => ({ data: { count: mockUnread.count, latestId: null } }),
  useFriends: () => ({ data: { friends: mockFriends.list, incoming: [], outgoing: [] } }),
}));

jest.mock('@/store/auth', () => ({
  useLevel: () => 2,
  useAuth: (selector: (state: { me: { id: string; displayName: string } }) => unknown) =>
    selector({ me: { id: 'u1', displayName: 'ilker' } }),
}));

jest.mock('@/components/Toast', () => ({ useToast: () => mockToast }));

/**
 * Where the "+" sent the reader. Only the imperative `router` is replaced: the
 * tab bar under test is the real one, built from the library's own files.
 */
const mockPush = jest.fn();
const mockNavigate = jest.fn();

jest.mock('expo-router', () => ({
  router: {
    push: (...args: unknown[]) => mockPush(...args),
    navigate: (...args: unknown[]) => mockNavigate(...args),
  },
}));

function Blank() {
  return null;
}

/** The real tab bar over four empty tabs, Gelen in front. */
async function renderTabs(): Promise<ReactTestRenderer> {
  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = create(
      <ExpoRoot
        context={getMockContext({
          '(tabs)/_layout': TabsLayout,
          '(tabs)/index': Blank,
          '(tabs)/friends': Blank,
          '(tabs)/inbox': Blank,
          '(tabs)/profile': Blank,
        })}
        location="/inbox"
      />
    );
  });
  return tree;
}

/** The round "+" in the middle of the bar, by the name a screen reader says. */
function createButton(tree: ReactTestRenderer, label: string): ReactTestInstance {
  const found = tree.root.findAll(
    (node) => node.props.accessibilityLabel === label && typeof node.props.onPress === 'function'
  );
  expect(found).not.toHaveLength(0);
  return found[0]!;
}

/** Every string drawn under a node. */
function textsOf(node: ReactTestInstance): string[] {
  return node
    .findAll((child) => typeof child.type === 'string' && typeof child.props.children === 'string')
    .map((child) => child.props.children as string);
}

/** The tab buttons, as the native views a screen reader announces. */
function tabsOf(tree: ReactTestRenderer): ReactTestInstance[] {
  return tree.root.findAll(
    (node) => typeof node.type === 'string' && typeof node.props.accessibilityState?.selected === 'boolean'
  );
}

describe('the tab bar to a screen reader', () => {
  let os: jest.ReplaceProperty<typeof Platform.OS> | null = null;
  afterEach(() => {
    os?.restore();
    os = null;
  });

  // The preset renders as iOS, where VoiceOver calls each tab a "düğme"
  // (button): only its name can say that it is a tab and which of the four
  it('says how many notifications are unread, and which tab of the four, in Turkish', async () => {
    expect(Platform.OS).toBe('ios');
    mockUnread.count = 3;
    const tree = await renderTabs();
    const tabs = tabsOf(tree);
    expect(tabs.map((tab) => tab.props.role)).toEqual(['button', 'button', 'button', 'button']);
    expect(tabs.map((tab) => tab.props.accessibilityLabel)).toEqual([
      'Çelınclar, sekme 1/4',
      'Kankalar, sekme 2/4',
      'Gelen, 3 okunmamış bildirim, sekme 3/4',
      'Ben, sekme 4/4',
    ]);
    // the badge the eye reads is still there
    expect(tabs[2]!.findAll((node) => typeof node.type === 'string' && node.props.children === 3)).not.toHaveLength(0);
    act(() => tree.unmount());
  }, 30_000);

  it('names Gelen plainly with nothing unread', async () => {
    mockUnread.count = 0;
    const tree = await renderTabs();
    expect(tabsOf(tree).map((tab) => tab.props.accessibilityLabel)).toEqual([
      'Çelınclar, sekme 1/4',
      'Kankalar, sekme 2/4',
      'Gelen, sekme 3/4',
      'Ben, sekme 4/4',
    ]);
    act(() => tree.unmount());
  });

  // there a tab has the tab role, which says it is a tab ("Sekme" on Android)
  it.each(['android', 'web'] as const)('leaves "sekme" out of the name on %s', async (platform) => {
    os = jest.replaceProperty(Platform, 'OS', platform);
    mockUnread.count = 3;
    const tree = await renderTabs();
    expect(tabsOf(tree).map((tab) => tab.props.accessibilityLabel)).toEqual([
      'Çelınclar',
      'Kankalar',
      'Gelen, 3 okunmamış bildirim',
      'Ben',
    ]);
    act(() => tree.unmount());
  });
});

describe('the "+" in the middle of the tab bar', () => {
  beforeEach(() => {
    mockUnread.count = 0;
    mockFriends.list = [{ id: 'u2' }];
    mockToast.mockClear();
    mockPush.mockClear();
    mockNavigate.mockClear();
  });

  it('is a button between the tabs, not a fifth tab', async () => {
    const tree = await renderTabs();
    const button = createButton(tree, 'Yeni çelınc aç');
    expect(button.props.accessibilityRole).toBe('button');
    // a tab says whether it is the chosen one; the "+" never does, and the four are still "N/4"
    expect(button.props.accessibilityState?.selected).toBeUndefined();
    expect(tabsOf(tree)).toHaveLength(4);
    act(() => tree.unmount());
  });

  it('opens the wizard', async () => {
    const tree = await renderTabs();
    act(() => createButton(tree, 'Yeni çelınc aç').props.onPress());
    expect(mockPush).toHaveBeenCalledWith('/challenge/new');
    expect(mockNavigate).not.toHaveBeenCalled();
    expect(mockToast).not.toHaveBeenCalled();
    act(() => tree.unmount());
  });

  // the wizard only says "birini ekle" at its friends step, after the type and the days
  it('goes to Kankalar instead, and says why, while there is nobody to challenge', async () => {
    mockFriends.list = [];
    const tree = await renderTabs();
    act(() => createButton(tree, 'Kanka ekle').props.onPress());
    expect(mockNavigate).toHaveBeenCalledWith('/(app)/(tabs)/friends');
    expect(mockPush).not.toHaveBeenCalled();
    expect(mockToast).toHaveBeenCalledWith(expect.objectContaining({ title: 'Önce bir kanka lazım' }));
    act(() => tree.unmount());
  });

  it('draws "Ben" as the reader\'s own initial, the Turkish capital of it', async () => {
    const tree = await renderTabs();
    const ben = tabsOf(tree)[3]!;
    expect(textsOf(ben)).toContain('İ');
    // no eggplant for a face any more, at any level
    expect(textsOf(tree.root).join(' ')).not.toContain('🍆');
    act(() => tree.unmount());
  });
});

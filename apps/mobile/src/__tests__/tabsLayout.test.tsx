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

jest.mock('@/hooks/queries', () => ({
  useUnread: () => ({ data: { count: mockUnread.count, latestId: null } }),
}));

jest.mock('@/store/auth', () => ({ useLevel: () => 2 }));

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

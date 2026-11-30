/**
 * The tab bar to a screen reader. The unread count is drawn inside the inbox
 * tab's icon, and on iOS the library names a tab "<label>, tab, N of 4" unless
 * the tab names itself: VoiceOver read "Gelen, tab, 3 of 4", in English and
 * without the 3 on the badge.
 */
import { ExpoRoot } from 'expo-router/build/ExpoRoot';
import { getMockContext } from 'expo-router/build/testing-library/mock-config';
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
  it('says how many notifications are unread, in Turkish', async () => {
    mockUnread.count = 3;
    const tree = await renderTabs();
    const tabs = tabsOf(tree);
    expect(tabs.map((tab) => tab.props.accessibilityLabel)).toEqual([
      'Çelınclar',
      'Kankalar',
      'Gelen, 3 okunmamış bildirim',
      'Ben',
    ]);
    // the badge the eye reads is still there
    expect(tabs[2]!.findAll((node) => typeof node.type === 'string' && node.props.children === 3)).not.toHaveLength(0);
    act(() => tree.unmount());
  }, 30_000);

  it('names Gelen plainly with nothing unread', async () => {
    mockUnread.count = 0;
    const tree = await renderTabs();
    expect(tabsOf(tree).map((tab) => tab.props.accessibilityLabel)).toEqual(['Çelınclar', 'Kankalar', 'Gelen', 'Ben']);
    act(() => tree.unmount());
  });
});

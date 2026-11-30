import { Tabs } from 'expo-router/js-tabs';
import { Platform, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Text } from '@/components/Text';
import { useUnread } from '@/hooks/queries';
import { useLevel } from '@/store/auth';
import { Colors, FontWeight, Layout, Radius } from '@/theme';

const ICONS: Record<string, string> = {
  index: '🔥',
  friends: '🫂',
  inbox: '📬',
  profile: '🍆',
};

/** "Nazik" asked for no 🍆, and the tab bar is on every screen. */
const POLITE_ICONS: Record<string, string> = { ...ICONS, profile: '👤' };

const LABELS: Record<string, string> = {
  index: 'Çelınclar',
  friends: 'Kankalar',
  inbox: 'Gelen',
  profile: 'Ben',
};

/** The tabs, left to right: the screens are listed from it, so a tab's name says where it really sits. */
const ORDER = ['index', 'friends', 'inbox', 'profile'];

/**
 * What a screen reader says for a tab, set for every tab: left out, iOS gets
 * "Gelen, tab, 3 of 4", English and without the badge's count. iOS draws a tab
 * as a plain button, so that name was also the only thing saying it is a tab
 * and which of the four: there the Turkish one says it too ("sekme 3/4").
 */
function accessibilityLabelOf(name: string, unreadCount: number): string {
  const label =
    name === 'inbox' && unreadCount > 0 ? `${LABELS.inbox}, ${unreadCount} okunmamış bildirim` : (LABELS[name] ?? name);
  return Platform.OS === 'ios' ? `${label}, sekme ${ORDER.indexOf(name) + 1}/${ORDER.length}` : label;
}

export default function TabsLayout() {
  const unread = useUnread();
  const unreadCount = unread.data?.count ?? 0;
  const icons = useLevel() === 1 ? POLITE_ICONS : ICONS;
  /**
   * The bar has to clear whatever the phone puts below it — the iPhone home
   * indicator, an Android gesture pill — or the system draws over the labels
   * and "Çelınclar" loses its bottom half. A hardcoded per-platform padding
   * cannot know that; the inset does.
   */
  const insets = useSafeAreaInsets();
  const bottomInset = Math.max(insets.bottom, 10);

  return (
    <Tabs
      screenOptions={({ route }) => ({
        headerShown: false,
        tabBarActiveTintColor: Colors.accent,
        tabBarInactiveTintColor: Colors.textFaint,
        tabBarStyle: [
          styles.bar,
          { height: Layout.tabBarHeight + bottomInset, paddingBottom: bottomInset },
        ],
        tabBarItemStyle: styles.item,
        tabBarLabelStyle: styles.label,
        tabBarLabel: LABELS[route.name] ?? route.name,
        tabBarAccessibilityLabel: accessibilityLabelOf(route.name, unreadCount),
        tabBarIcon: ({ focused }) => (
          <View style={styles.iconWrap}>
            <Text style={[styles.icon, !focused && styles.iconDim]}>{icons[route.name] ?? '•'}</Text>
            {route.name === 'inbox' && unreadCount > 0 ? (
              <View style={styles.badge}>
                <Text style={styles.badgeText} numberOfLines={1}>
                  {unreadCount > 99 ? '99+' : unreadCount}
                </Text>
              </View>
            ) : null}
          </View>
        ),
      })}>
      {ORDER.map((name) => (
        <Tabs.Screen key={name} name={name} />
      ))}
    </Tabs>
  );
}

const styles = StyleSheet.create({
  bar: {
    backgroundColor: Colors.surface,
    borderTopColor: Colors.border,
    borderTopWidth: 1,
    paddingTop: 8,
  },
  item: { paddingVertical: 2 },
  /**
   * The tab's icon box (28) and this label need 4 dp more than the bar leaves
   * them. A phone's text does not shrink, so the label sits in the tab's bottom
   * padding; on the web a flex column shrank it to 9 of its 14 and its one-line
   * clip cut "Çelınclar" in half. flexShrink 0 draws the web as a phone does.
   */
  label: { fontSize: 10, lineHeight: 14, fontWeight: FontWeight.bold, letterSpacing: 0.2, marginTop: 2, flexShrink: 0 },
  iconWrap: { width: 30, height: 22, alignItems: 'center', justifyContent: 'center' },
  icon: { fontSize: 18, lineHeight: 22 },
  iconDim: { opacity: 0.45 },
  badge: {
    position: 'absolute',
    top: -4,
    right: -6,
    minWidth: 16,
    height: 16,
    paddingHorizontal: 4,
    borderRadius: Radius.pill,
    backgroundColor: Colors.accent,
    alignItems: 'center',
    justifyContent: 'center',
  },
  badgeText: { color: Colors.white, fontSize: 9, fontWeight: FontWeight.black },
});

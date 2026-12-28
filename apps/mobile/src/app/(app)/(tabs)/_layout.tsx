import { router } from 'expo-router';
import { BottomTabBar, Tabs, type BottomTabBarProps } from 'expo-router/js-tabs';
import { Platform, Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Avatar } from '@/components/Avatar';
import { Text } from '@/components/Text';
import { useToast } from '@/components/Toast';
import { useFriends, useUnread } from '@/hooks/queries';
import { useAuth, useLevel } from '@/store/auth';
import { Colors, FontWeight, Layout, Radius } from '@/theme';
import { byLevel } from '@/utils/levelCopy';

const ICONS: Record<string, string> = {
  index: '🔥',
  friends: '🫂',
  inbox: '📬',
};

const LABELS: Record<string, string> = {
  index: 'Çelınclar',
  friends: 'Kankalar',
  inbox: 'Gelen',
  profile: 'Ben',
};

/** The tabs, left to right: the screens are listed from it, so a tab's name says where it really sits. */
const ORDER = ['index', 'friends', 'inbox', 'profile'];

/** The round "+" in the middle of the bar, and the room the two tabs beside it leave for it. */
const CREATE_SIZE = 48;
const CREATE_GAP = CREATE_SIZE + 16;

/**
 * What a screen reader says for a tab, set for every tab: left out, iOS gets
 * "Gelen, tab, 3 of 4", English and without the badge's count. iOS draws a tab
 * as a plain button, so that name was also the only thing saying it is a tab
 * and which of the four: there the Turkish one says it too ("sekme 3/4").
 * The "+" between them is a button, not a tab, and is not counted.
 */
function accessibilityLabelOf(name: string, unreadCount: number): string {
  const label =
    name === 'inbox' && unreadCount > 0 ? `${LABELS.inbox}, ${unreadCount} okunmamış bildirim` : (LABELS[name] ?? name);
  return Platform.OS === 'ios' ? `${label}, sekme ${ORDER.indexOf(name) + 1}/${ORDER.length}` : label;
}

export default function TabsLayout() {
  const unread = useUnread();
  const unreadCount = unread.data?.count ?? 0;
  const me = useAuth((s) => s.me);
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
      tabBar={(props) => <TabBarWithCreate {...props} />}
      screenOptions={({ route }) => ({
        headerShown: false,
        tabBarActiveTintColor: Colors.accent,
        tabBarInactiveTintColor: Colors.textFaint,
        tabBarStyle: [
          styles.bar,
          { height: Layout.tabBarHeight + bottomInset, paddingBottom: bottomInset },
        ],
        // the two tabs in the middle stand back from the centre, where the "+" is
        tabBarItemStyle: [
          styles.item,
          route.name === 'friends' && styles.itemBeforeCreate,
          route.name === 'inbox' && styles.itemAfterCreate,
        ],
        tabBarLabelStyle: styles.label,
        tabBarLabel: LABELS[route.name] ?? route.name,
        tabBarAccessibilityLabel: accessibilityLabelOf(route.name, unreadCount),
        tabBarIcon: ({ focused }) => (
          <View style={styles.iconWrap}>
            {route.name === 'profile' ? (
              // "Ben" is the reader's own circle, as every screen draws them
              <Avatar id={me?.id} name={me?.displayName} size={22} style={!focused ? styles.iconDim : undefined} />
            ) : (
              <Text style={[styles.icon, !focused && styles.iconDim]}>{ICONS[route.name] ?? '•'}</Text>
            )}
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

/**
 * The library's own bar, with the round "+" laid over its middle. The bar keeps
 * everything it does for the four tabs (their roles, their links on the web,
 * the height the screens above are laid out by); the "+" is one more button,
 * in the gap the two middle tabs leave.
 */
function TabBarWithCreate(props: BottomTabBarProps) {
  const level = useLevel();
  const toast = useToast();
  const friends = useFriends();
  // a çelınc cannot be opened alone, and the wizard only says so at its
  // friends step, after the type and the days are chosen: straight to
  // Kankalar instead, with a word on why
  const noFriends = friends.data ? friends.data.friends.length === 0 : false;
  const bottomInset = Math.max(props.insets.bottom, 10);

  const create = () => {
    if (noFriends) {
      toast({
        title: byLevel(level, 'Önce bir arkadaş ekle', 'Önce bir kanka lazım', 'Önce kurban lazım lan'),
        body: byLevel(
          level,
          'Çelınc en az iki kişiyle açılır.',
          'Tek başına çelınc olmaz. Birini ekle, sonra aç.',
          'Tek başına çelınc mı olur? Birini ekle, sonra aç.'
        ),
        kind: 'info',
      });
      router.navigate('/(app)/(tabs)/friends');
      return;
    }
    router.push('/challenge/new');
  };

  return (
    <View>
      <BottomTabBar {...props} />
      <View pointerEvents="box-none" style={[styles.createWrap, { bottom: bottomInset }]}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={noFriends ? 'Kanka ekle' : 'Yeni çelınc aç'}
          hitSlop={6}
          onPress={create}
          style={({ pressed }) => [styles.create, pressed && styles.createPressed]}>
          <View style={styles.plusAcross} />
          <View style={styles.plusDown} />
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    backgroundColor: Colors.surface,
    borderTopColor: Colors.border,
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: 8,
  },
  item: { paddingVertical: 2 },
  itemBeforeCreate: { marginRight: CREATE_GAP / 2 },
  itemAfterCreate: { marginLeft: CREATE_GAP / 2 },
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
  /** over the bar's own row of tabs (its height less the inset under it), nothing else of it touchable */
  createWrap: {
    position: 'absolute',
    left: 0,
    right: 0,
    height: Layout.tabBarHeight,
    alignItems: 'center',
    justifyContent: 'center',
  },
  create: {
    width: CREATE_SIZE,
    height: CREATE_SIZE,
    borderRadius: Radius.pill,
    backgroundColor: Colors.accent,
    alignItems: 'center',
    justifyContent: 'center',
  },
  createPressed: { opacity: 0.8, transform: [{ scale: 0.96 }] },
  // the "+" is two bars, not a glyph: a font's plus sits off-centre in a circle, by a different amount on each phone
  plusAcross: { position: 'absolute', width: 20, height: 3, borderRadius: 2, backgroundColor: Colors.white },
  plusDown: { position: 'absolute', width: 3, height: 20, borderRadius: 2, backgroundColor: Colors.white },
});

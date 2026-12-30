import { router } from 'expo-router';
import { createContext, useContext, useState, type ReactNode } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { SafeAreaInsetsContext, useSafeAreaInsets } from 'react-native-safe-area-context';

import { Text } from '@/components/Text';
import { useConnection } from '@/hooks/useConnection';
import { serverUrlIsEditable } from '@/lib/config';
import { useAuth } from '@/store/auth';
import { Colors, Spacing } from '@/theme';
import { isLoopbackUrl, needsSameNetwork } from '@/utils/url';

/**
 * A thin strip at the top of the app when the server cannot be reached while
 * signed in. Tapping it opens Ayarlar, where the server address is changed,
 * because on a home network that is almost always the actual problem.
 *
 * Signed in and gone for minutes, the likeliest story is `npm run internet`
 * restarted under a new tunnel address. Only the friend who runs it knows the
 * new one, so the strip says to ask for the new link, which Ayarlar → Sunucu
 * takes without logging out.
 *
 * The strip reaches up under the status bar and pads itself clear of it: the
 * Android build is edge-to-edge, so a strip that started at y = 0 sat behind
 * the clock and the camera cutout, and a tap there pulled the shade down
 * instead. Everything below it (the Stack) is told the top inset is already
 * taken, or each screen would leave that room a second time.
 */
export function OfflineFrame({ children }: { children: ReactNode }) {
  const { online, checked, longOffline, answered } = useConnection();
  const serverUrl = useAuth((state) => state.serverUrl);
  // The probe runs only while signed in (useConnection), so signed out there
  // is nothing to show. (auth) is guarded off once a token exists, so the
  // strip leads to Ayarlar, where the address is changed.
  const signedIn = useAuth((state) => !!state.token);
  const insets = useSafeAreaInsets();
  const shown = signedIn && checked && !online;
  const editable = serverUrlIsEditable();
  const moved = signedIn && longOffline && editable;
  // kept while hidden, so the strip coming back has its height from the first frame
  const [stripHeight, setStripHeight] = useState(0);
  const { text, label } = stripWords({
    home: needsSameNetwork(serverUrl),
    // a server on this very device (the web build next to it) needs no internet
    answered: answered || isLoopbackUrl(serverUrl),
    moved,
    editable,
  });

  return (
    <>
      {shown ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={label}
          onPress={() => router.push('/settings')}
          onLayout={(event) => setStripHeight(event.nativeEvent.layout.height)}
          style={[styles.wrap, { paddingTop: insets.top + STRIP_PADDING }]}>
          <View style={styles.dot} />
          {/* Wraps instead of cutting: on one line no phone ever showed the
              "Adresi düzelt →" that says what a tap does, and at a larger
              font the moved text lost its own. */}
          <Text variant="micro" color={Colors.white} style={styles.text}>
            {text}
          </Text>
        </Pressable>
      ) : null}
      {/* Mounted whether or not the strip shows: putting it in and taking it
          out would remount the Stack below and lose where the user was. */}
      <StripHeightContext.Provider value={shown ? stripHeight : 0}>
        <SafeAreaInsetsContext.Provider value={shown ? { ...insets, top: 0 } : insets}>
          {children}
        </SafeAreaInsetsContext.Provider>
      </StripHeightContext.Provider>
    </>
  );
}

/**
 * What the strip says, the likeliest and cheapest thing to check first. It
 * used to go straight to "the address may have changed, ask for a new link",
 * to a friend whose phone had only dropped off the home Wi-Fi: the address was
 * fine and there was no new link to ask for.
 *
 *  - a home address: the Wi-Fi, since nothing outside that network reaches it,
 *    then the server itself: at home it is mostly a PC somebody switched off;
 *  - a tunnel nobody answered for: the phone's own internet;
 *  - a tunnel something answered for (`answered`): the phone is online, so the
 *    server or its address is all that is left.
 *
 * A build with its address baked in has none to fix: Ayarlar shows no Sunucu
 * card there, so an arrow would lead nowhere.
 */
function stripWords(at: { home: boolean; answered: boolean; moved: boolean; editable: boolean }): {
  text: string;
  label: string;
} {
  if (at.home && !at.answered) {
    return at.moved
      ? {
          text: 'Önce Wi-Fi’ye bak, sunucuyla aynı ağda mısın? Aynı ağdaysan sunucu kapalı ya da adresi değişmiş olabilir, sunucuyu açan kankana sor →',
          label: 'Sunucuya ulaşılamıyor. Önce Wi-Fi’ye bak, aynı ağdaysan sunucu kapalı olabilir, adresi değiştiyse yenisini yaz',
        }
      : {
          text: 'Sunucuya bağlanamıyorum. Önce Wi-Fi’ye bak, sunucuyla aynı ağda olman lazım. Girdiklerin duruyor, bağlanınca gider.',
          label: 'Sunucuya ulaşılamıyor, önce Wi-Fi’ye bak',
        };
  }
  if (at.moved) {
    return {
      text: at.answered
        ? 'Adres değişmiş olabilir. Kankandan yeni bağlantıyı iste →'
        : 'Önce internetine bak. İnternetin varsa adres değişmiş olabilir, kankandan yeni bağlantıyı iste →',
      label: at.answered
        ? 'Sunucunun adresi değişmiş olabilir, yeni adresi yaz'
        : 'Sunucuya ulaşılamıyor. Önce internetine bak, internetin varsa yeni adresi yaz',
    };
  }
  const lead = at.answered ? 'Sunucuya bağlanamıyorum.' : 'Sunucuya bağlanamıyorum, internetin var mı?';
  return at.editable
    ? {
        text: `${lead} Girdiklerin kaydedildi, bağlanınca gönderilir. Adresi düzelt →`,
        label: 'Sunucuya ulaşılamıyor, adresi düzenle',
      }
    : {
        text: `${lead} Girdiklerin kaydedildi, bağlanınca gönderilir.`,
        label: 'Sunucuya ulaşılamıyor, girdiklerin kaydedildi',
      };
}

const StripHeightContext = createContext(0);

/**
 * How far the offline strip pushes the screens down, 0 while it is hidden. A
 * KeyboardAvoidingView measures its frame against its parent, not the window,
 * so a keyboard form under the strip adds this to its offset (Screen), or it
 * stops this far short of the keyboard, as on the entry form typed in a
 * basement.
 */
export function useOfflineStripHeight(): number {
  return useContext(StripHeightContext);
}

const STRIP_PADDING = 6;

const styles = StyleSheet.create({
  wrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm,
    backgroundColor: Colors.dangerDim,
    paddingHorizontal: Spacing.lg,
    paddingBottom: STRIP_PADDING,
  },
  dot: { width: 6, height: 6, borderRadius: 3, backgroundColor: Colors.danger },
  text: { flex: 1 },
});

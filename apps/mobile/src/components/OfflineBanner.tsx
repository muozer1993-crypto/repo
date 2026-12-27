import { router } from 'expo-router';
import { createContext, useContext, useState, type ReactNode } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { SafeAreaInsetsContext, useSafeAreaInsets } from 'react-native-safe-area-context';

import { Text } from '@/components/Text';
import { useToastRoutesTop } from '@/components/Toast';
import { useConnection } from '@/hooks/useConnection';
import { serverUrlIsEditable } from '@/lib/config';
import { useAuth } from '@/store/auth';
import { Colors, Spacing } from '@/theme';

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
  const { online, checked, longOffline } = useConnection();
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
  // the headers start under the strip: a toast waiting below them has to know (Toast)
  useToastRoutesTop(shown ? stripHeight : 0);
  // A build with its address baked in has none to fix: Ayarlar shows no
  // Sunucu card there, so "Adresi düzelt →" would lead nowhere.
  const text = moved
    ? 'Adres değişmiş olabilir. Kankandan yeni bağlantıyı iste →'
    : editable
      ? 'Sunucuya bağlanamıyorum. Girdiklerin kaydedildi, bağlanınca gönderilir. Adresi düzelt →'
      : 'Sunucuya bağlanamıyorum. Girdiklerin kaydedildi, bağlanınca gönderilir.';
  const label = moved
    ? 'Sunucunun adresi değişmiş olabilir, yeni adresi yaz'
    : editable
      ? 'Sunucuya ulaşılamıyor, adresi düzenle'
      : 'Sunucuya ulaşılamıyor, girdiklerin kaydedildi';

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

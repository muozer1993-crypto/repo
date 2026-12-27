import { router, useIsFocused } from 'expo-router';
import { useEffect, useState } from 'react';
import { StyleSheet } from 'react-native';

import { EmptyState } from '@/components/EmptyState';
import { Screen } from '@/components/Screen';
import { useAuth } from '@/store/auth';
import { leaveForTab } from '@/utils/navigation';

/**
 * Where an address that matches no screen lands: a link typed or pasted wrong,
 * or one an older app made. Without this file expo-router draws its own
 * "Unmatched Route" page, in English and outside the root layout: no toast
 * could show over it, and on the web it was the one page without a title.
 *
 * It sits on the root stack, outside the app, like the invite link: signed in
 * or not, over whatever was open when the link came (the app, the welcome
 * slides, the login, a sign-up form half filled in). Its button leaves that as
 * it was.
 */
export default function NotFoundScreen() {
  const signedIn = useAuth((s) => !!s.token);
  const focused = useIsFocused();

  // The session ended with this screen in the stack: a 401 while it shows, or
  // "Çıkış yap" in Ayarlar, which the offline strip opens over any screen. The
  // guard takes the app away and this is what is left, where the login
  // belongs. Only once it is in front again, and on the next tick: in this one
  // the root stack is still losing the app.
  const [cameSignedIn] = useState(signedIn);
  const sessionEnded = cameSignedIn && !signedIn;
  useEffect(() => {
    if (!sessionEnded || !focused) return;
    const timer = setTimeout(() => router.replace('/(auth)/login'), 0);
    return () => clearTimeout(timer);
  }, [sessionEnded, focused]);

  const leave = () => {
    if (signedIn) leaveForTab('/(app)/(tabs)');
    // Signed out, a link that came with the app open lies over the login or
    // the sign-up form: a replace put a second login on them, and back from
    // it showed the first again.
    else if (router.canGoBack()) router.back();
    else router.replace('/(auth)/login');
  };

  return (
    <Screen contentStyle={styles.center}>
      <EmptyState
        emoji="🫥"
        title="Burada bir şey yok"
        subtitle="Bu bağlantı hiçbir ekrana çıkmıyor. Yanlış yazılmış ya da eskimiş olabilir."
        actionLabel="Ana ekrana dön"
        onAction={leave}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  center: { justifyContent: 'center' },
});

import { router } from 'expo-router';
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
 * or not, and left the same way.
 */
export default function NotFoundScreen() {
  const token = useAuth((s) => s.token);
  const home = () => (token ? leaveForTab('/(app)/(tabs)') : router.replace('/(auth)/login'));

  return (
    <Screen contentStyle={styles.center}>
      <EmptyState
        emoji="🫥"
        title="Burada bir şey yok"
        subtitle="Bu bağlantı hiçbir ekrana çıkmıyor. Yanlış yazılmış ya da eskimiş olabilir."
        actionLabel="Ana ekrana dön"
        onAction={home}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  center: { justifyContent: 'center' },
});

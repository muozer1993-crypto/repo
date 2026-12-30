import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { Button } from '@/components/Button';
import { Sheet } from '@/components/Sheet';
import { Text } from '@/components/Text';
import { isXiaomi } from '@/services/deviceBrand';
import { Colors, Radius, Spacing } from '@/theme';

export interface UsageAccessHelpProps {
  /** the system page with the usage-access switches */
  onOpenAccess: () => void;
  /** KOYDUM's App info page, where the unlock is */
  onOpenInfo: () => void;
}

/**
 * The way past Android 15's "Kısıtlanmış ayar" (services/screenTime
 * `usageAccessMayBeRestricted`), one step at a time, each with the button that
 * opens its page. It used to be one paragraph naming a path through Settings,
 * and it named the ⋮ only: on a POCO the unlock sits at the bottom of the App
 * info page instead. The order matters: the unlock turns up on that page only
 * after the grey switch has been refused once.
 *
 * Shown by the screens only while access is missing, so giving it takes the
 * sheet away with the rest.
 */
export function UsageAccessHelp({ onOpenAccess, onOpenInfo }: UsageAccessHelpProps) {
  const [open, setOpen] = useState(false);
  const steps = [
    {
      text: 'KOYDUM’un gri anahtarına bir kere bas. Telefon “Kısıtlanmış ayar” deyip açmayacak. Olsun, bu lazımdı, geri gel.',
      action: 'Anahtara git',
      onPress: onOpenAccess,
    },
    {
      text: isXiaomi()
        ? 'KOYDUM’un bilgi sayfasında en alta in, “Kısıtlanmış ayarlara izin ver”e bas. Altta yoksa sağ üstteki ⋮ menüsündedir.'
        : 'KOYDUM’un bilgi sayfasında sağ üstteki ⋮ menüsüne gir, “Kısıtlanmış ayarlara izin ver”e bas. Orada yoksa sayfanın en altına in.',
      action: 'Bilgi sayfasına git',
      onPress: onOpenInfo,
    },
    {
      text: 'Anahtara bir daha bas. Bu sefer açılır.',
      action: 'Anahtarı aç',
      onPress: onOpenAccess,
    },
  ];

  return (
    <View style={styles.wrap}>
      <Text variant="tiny" muted>
        Anahtar gri mi, “Kısıtlanmış ayar” mı diyor? Üç adımda açılıyor.
      </Text>
      <Button title="Nasıl açılır?" variant="secondary" size="sm" style={styles.open} onPress={() => setOpen(true)} />
      <Sheet visible={open} onClose={() => setOpen(false)} title="Gri anahtar nasıl açılır?">
        <Text variant="small" muted>
          Android, Play Store’dan gelmeyen uygulamaya önce bir naz yapıyor. Sırayla git.
        </Text>
        {steps.map((step, index) => (
          <View key={step.action} style={styles.step}>
            <Text variant="title" color={Colors.accent}>
              {index + 1}
            </Text>
            <View style={styles.stepBody}>
              <Text variant="small">{step.text}</Text>
              {/* ghost has a border: secondary is the very colour of this card */}
              <Button title={step.action} variant="ghost" size="sm" style={styles.open} onPress={step.onPress} />
            </View>
          </View>
        ))}
      </Sheet>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: Spacing.sm, marginTop: Spacing.sm },
  open: { alignSelf: 'flex-start' },
  step: {
    flexDirection: 'row',
    gap: Spacing.md,
    padding: Spacing.md,
    borderRadius: Radius.md,
    backgroundColor: Colors.surfaceHigh,
  },
  stepBody: { flex: 1, gap: Spacing.sm },
});

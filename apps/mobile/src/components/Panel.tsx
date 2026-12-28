import { Children, type ReactNode } from 'react';
import { Pressable, StyleSheet, View, type ViewStyle } from 'react-native';

import { Text } from '@/components/Text';
import { Colors, Radius, Spacing } from '@/theme';

export interface PanelProps {
  children: ReactNode;
  style?: ViewStyle;
  /** `false` for a panel that is one block of content, not a list of rows: no hairlines between its children */
  divided?: boolean;
}

/**
 * A card of the calmer look: one flat surface with rows on it, a hairline
 * between each two. No border, no shadow, no coloured edge: on a #0B0B0F page
 * the surface alone says where the card ends.
 *
 * It does not clip its children. A row that grows while it is on screen (a
 * list that opens under it) inside a clipped, rounded box is what stopped
 * painting on Android (see Card's `clip`), and nothing here draws past the
 * corners: rows answer a press by fading, not by a background of their own.
 */
export function Panel({ children, style, divided = true }: PanelProps) {
  // null, false and undefined are dropped, so a row behind a condition leaves no hairline of its own
  const rows = Children.toArray(children);
  return (
    <View style={[styles.panel, style]}>
      {rows.map((row, index) => (
        <View key={index}>
          {divided && index > 0 ? <View style={styles.hairline} /> : null}
          {row}
        </View>
      ))}
    </View>
  );
}

export interface PanelRowProps {
  /** an emoji in front of the row: a çelınc's type, what a list entry is about */
  icon?: string;
  /** anything else in front of it (a person's circle); wins over `icon` */
  leading?: ReactNode;
  title: string;
  /** how many lines the title may take (a çelınc's name is 40 letters at most) */
  titleLines?: number;
  subtitle?: string | null;
  subtitleLines?: number;
  /**
   * At the row's end and part of the same press: a number, how many days are
   * left, a ›. Text only, nothing with a press of its own.
   */
  trailing?: ReactNode;
  /**
   * Buttons at the row's end. They stand beside the pressable part, never
   * inside it: a row that is one button swallows the buttons in it for a
   * screen reader, which reads them out and can press none of them.
   */
  actions?: ReactNode;
  /** under the texts, as wide as they are: a thin bar, a second line of buttons */
  below?: ReactNode;
  onPress?: () => void;
  accessibilityLabel?: string;
  accessibilityHint?: string;
  style?: ViewStyle;
}

/** One row of a Panel: what it is about on the left, what can be done about it on the right. */
export function PanelRow({
  icon,
  leading,
  title,
  titleLines = 2,
  subtitle,
  subtitleLines = 2,
  trailing,
  actions,
  below,
  onPress,
  accessibilityLabel,
  accessibilityHint,
  style,
}: PanelRowProps) {
  const body = (
    <>
      {leading ?? (icon ? <Text style={styles.icon}>{icon}</Text> : null)}
      <View style={styles.texts}>
        <Text variant="body" bold numberOfLines={titleLines}>
          {title}
        </Text>
        {subtitle ? (
          <Text variant="small" muted numberOfLines={subtitleLines}>
            {subtitle}
          </Text>
        ) : null}
        {below}
      </View>
      {trailing}
    </>
  );
  return (
    <View style={[styles.row, style]}>
      {onPress ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={accessibilityLabel}
          accessibilityHint={accessibilityHint}
          onPress={onPress}
          style={({ pressed }) => [styles.main, pressed && styles.pressed]}>
          {body}
        </Pressable>
      ) : (
        <View style={styles.main}>{body}</View>
      )}
      {actions ? <View style={styles.actions}>{actions}</View> : null}
    </View>
  );
}

/** The › at the end of a row that leads somewhere. */
export function RowChevron() {
  return (
    <Text variant="lead" faint style={styles.chevron}>
      ›
    </Text>
  );
}

const styles = StyleSheet.create({
  panel: { backgroundColor: Colors.surface, borderRadius: Radius.lg },
  hairline: { height: StyleSheet.hairlineWidth, backgroundColor: Colors.border, marginHorizontal: Spacing.lg },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.md,
    paddingHorizontal: Spacing.lg,
    paddingVertical: Spacing.md + 2,
    minHeight: 60,
  },
  main: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: Spacing.md },
  pressed: { opacity: 0.6 },
  icon: { fontSize: 24, lineHeight: 30, width: 32, textAlign: 'center' },
  texts: { flex: 1, gap: 2 },
  actions: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, flexShrink: 0 },
  chevron: { flexShrink: 0 },
});

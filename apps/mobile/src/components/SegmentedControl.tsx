import { Pressable, StyleSheet, View, type ViewStyle } from 'react-native';

import { Text } from '@/components/Text';
import { Colors, Radius, Spacing } from '@/theme';

export interface SegmentOption<T extends string | number> {
  value: T;
  label: string;
  emoji?: string;
}

export interface SegmentedControlProps<T extends string | number> {
  options: SegmentOption<T>[];
  value: T;
  onChange: (value: T) => void;
  style?: ViewStyle;
}

export function SegmentedControl<T extends string | number>({
  options,
  value,
  onChange,
  style,
}: SegmentedControlProps<T>) {
  return (
    <View style={[styles.wrap, style]}>
      {options.map((opt, index) => {
        const active = opt.value === value;
        return (
          <Pressable
            key={String(opt.value)}
            accessibilityRole="button"
            accessibilityState={{ selected: active }}
            hitSlop={{
              top: EDGE,
              bottom: EDGE,
              left: index === 0 ? EDGE : GAP / 2,
              right: index === options.length - 1 ? EDGE : GAP / 2,
            }}
            onPress={() => onChange(opt.value)}
            style={[styles.segment, active && styles.segmentActive]}>
            <Text
              variant="tiny"
              bold
              numberOfLines={1}
              color={active ? Colors.black : Colors.textMuted}>
              {opt.emoji ? `${opt.emoji} ` : ''}
              {opt.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

/**
 * A tap anywhere on the pill picks the segment under it, and the pill is 44 dp
 * tall: each segment is at least 36 dp and reaches over the pill's padding and
 * border (hitSlop). It used to answer only 32 dp inside the outline, so a tap
 * near its edge kept the old choice. Sideways a segment reaches half the gap,
 * so neighbours never overlap (the later one would take the tap), and nothing
 * reaches past the pill: iOS ignores slop outside a parent that its children
 * do not overflow.
 */
const PADDING = 3;
const BORDER = 1;
const GAP = 3;
const EDGE = PADDING + BORDER;
const PILL_HEIGHT = 44;

const styles = StyleSheet.create({
  wrap: {
    flexDirection: 'row',
    backgroundColor: Colors.surface,
    borderRadius: Radius.pill,
    borderWidth: BORDER,
    borderColor: Colors.border,
    padding: PADDING,
    gap: GAP,
  },
  segment: {
    flex: 1,
    minHeight: PILL_HEIGHT - 2 * EDGE,
    paddingVertical: Spacing.sm,
    paddingHorizontal: Spacing.xs,
    borderRadius: Radius.pill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  segmentActive: { backgroundColor: Colors.yellow },
});

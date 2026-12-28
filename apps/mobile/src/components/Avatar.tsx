import { StyleSheet, View, type ViewStyle } from 'react-native';

import { Text } from '@/components/Text';
import { Colors, FontWeight, Radius } from '@/theme';
import { initialOf, personColor } from '@/utils/personColor';

export interface AvatarProps {
  /**
   * The person's id. Their circle takes its colour from it, so it is the same
   * one on every screen; without an id the name picks the colour.
   */
  id?: string | null;
  name?: string;
  /**
   * Something that is not a person (a çelınc's type, "herkes"): the emoji on a
   * plain circle. A person is never drawn as an emoji: every account used to
   * start as the same 🍆 and nobody changed it, so a list of friends was a
   * column of eggplants.
   */
  emoji?: string | null;
  size?: number;
  ring?: string | null;
  style?: ViewStyle;
}

/** A person as a coloured circle with their initial; `personColor` keeps the colour theirs. */
export function Avatar({ id, name, emoji, size = 44, ring, style }: AvatarProps) {
  const person = !emoji;
  return (
    <View
      // the circle says nothing the name beside it does not: a screen reader
      // that stopped on it read out a lone letter before every name
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[
        styles.base,
        {
          width: size,
          height: size,
          borderRadius: Radius.pill,
          backgroundColor: person ? personColor(id ?? name) : Colors.surfaceHigh,
          borderWidth: ring ? 2 : 0,
          borderColor: ring ?? 'transparent',
        },
        style,
      ]}>
      {person ? (
        <Text
          style={{
            color: Colors.white,
            fontSize: Math.round(size * 0.42),
            lineHeight: Math.round(size * 0.54),
            fontWeight: FontWeight.bold,
          }}>
          {initialOf(name)}
        </Text>
      ) : (
        <Text style={{ fontSize: size * 0.5, lineHeight: size * 0.62 }}>{emoji}</Text>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  base: {
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
});

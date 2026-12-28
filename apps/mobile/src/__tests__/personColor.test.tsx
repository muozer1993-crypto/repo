/**
 * A person's circle: the initial of their name in a colour that is theirs. It
 * replaced the avatar emoji, which every account started with the same one of
 * (🍆) and nobody changed, so a list of friends was a column of eggplants.
 */
import { StyleSheet } from 'react-native';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';

import { Avatar } from '@/components/Avatar';
import { Colors } from '@/theme';
import { PERSON_COLORS, initialOf, personColor } from '@/utils/personColor';

/** WCAG relative luminance of a #RRGGBB colour. */
function luminance(hex: string): number {
  const channel = (index: number) => {
    const value = parseInt(hex.slice(1 + index * 2, 3 + index * 2), 16) / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(0) + 0.7152 * channel(1) + 0.0722 * channel(2);
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

describe('personColor', () => {
  it('gives the same person the same colour every time', () => {
    const id = 'c0ffee00-1234-4abc-9def-000000000001';
    expect(personColor(id)).toBe(personColor(id));
    expect(PERSON_COLORS).toContain(personColor(id));
  });

  it('spreads ids over the whole palette, including ones that differ in a single character', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 400; i += 1) seen.add(personColor(`user-${i}`));
    expect(seen.size).toBe(PERSON_COLORS.length);
    // neighbours do not all land on one colour
    const neighbours = new Set(['a1', 'a2', 'a3', 'a4', 'a5', 'a6'].map((id) => personColor(id)));
    expect(neighbours.size).toBeGreaterThan(2);
  });

  it('has a colour for nobody too', () => {
    expect(personColor(null)).toMatch(/^#[0-9A-F]{6}$/);
    expect(personColor(undefined)).toBe(personColor(''));
  });

  // the initial is white and can be 9 dp tall in the tab bar; the circle sits on the page or on a card
  it.each(PERSON_COLORS)('%s carries a white initial and stands off the page and a card', (colour) => {
    expect(contrast(colour, Colors.white)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(colour, Colors.bg)).toBeGreaterThanOrEqual(3);
    expect(contrast(colour, Colors.surface)).toBeGreaterThanOrEqual(3);
  });

  it('keeps the brand pink for the app itself', () => {
    expect(PERSON_COLORS).not.toContain(Colors.accent);
  });
});

describe('initialOf', () => {
  it('is the first letter as a Turkish capital', () => {
    expect(initialOf('kaan')).toBe('K');
    expect(initialOf('irem')).toBe('İ');
    expect(initialOf('ışık')).toBe('I');
    expect(initialOf('şule')).toBe('Ş');
    expect(initialOf('  emre ')).toBe('E');
  });

  it('shows an emoji a name starts with whole, and "?" for no name', () => {
    expect(initialOf('🔥 Ali')).toBe('🔥');
    expect(initialOf('')).toBe('?');
    expect(initialOf(null)).toBe('?');
  });
});

describe('Avatar', () => {
  function render(element: React.ReactElement): ReactTestRenderer {
    let tree!: ReactTestRenderer;
    act(() => {
      tree = create(element);
    });
    return tree;
  }

  /** The circle's host view and the one string in it. */
  function circleOf(tree: ReactTestRenderer): { colour: unknown; text: string } {
    const host = tree.root.findAll((node) => typeof node.type === 'string')[0]!;
    const text = tree.root.find((node) => typeof node.type === 'string' && typeof node.props.children === 'string');
    return { colour: StyleSheet.flatten(host.props.style).backgroundColor, text: text.props.children as string };
  }

  it('draws a person as their initial on their own colour', () => {
    const tree = render(<Avatar id="u-kaan" name="kaan" />);
    expect(circleOf(tree)).toEqual({ colour: personColor('u-kaan'), text: 'K' });
    act(() => tree.unmount());
  });

  it('keeps the colour when the name changes, since the id picks it', () => {
    const before = render(<Avatar id="u-1" name="Serkan" />);
    const after = render(<Avatar id="u-1" name="Serkan Abi" />);
    expect(circleOf(after).colour).toBe(circleOf(before).colour);
    act(() => before.unmount());
    act(() => after.unmount());
  });

  it('draws something that is not a person as its emoji, on a plain circle', () => {
    const tree = render(<Avatar emoji="👥" name="Herkes" />);
    expect(circleOf(tree)).toEqual({ colour: Colors.surfaceHigh, text: '👥' });
    act(() => tree.unmount());
  });

  it('is not read out: the name stands beside it', () => {
    const tree = render(<Avatar id="u-1" name="Tolga" />);
    const host = tree.root.findAll((node) => typeof node.type === 'string')[0]!;
    expect(host.props.importantForAccessibility).toBe('no-hide-descendants');
    expect(host.props.accessibilityElementsHidden).toBe(true);
    act(() => tree.unmount());
  });
});

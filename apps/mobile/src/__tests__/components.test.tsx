import type { ParticipantView } from '@koydum/shared';
import { getChallengeType } from '@koydum/shared';
import { NavigationContext } from 'expo-router/react-navigation';
import { useEffect, useState, type ReactElement } from 'react';
import { AccessibilityInfo, KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import { SafeAreaProvider, useSafeAreaInsets, type EdgeInsets } from 'react-native-safe-area-context';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';

import { Button } from '@/components/Button';
import { Chip } from '@/components/Chip';
import { formatRemaining } from '@/components/Countdown';
import { Input } from '@/components/Input';
import { OfflineFrame } from '@/components/OfflineBanner';
import { ProgressBar } from '@/components/ProgressBar';
import { Screen } from '@/components/Screen';
import { SegmentedControl } from '@/components/SegmentedControl';
import { Sheet } from '@/components/Sheet';
import { Standings } from '@/components/Standings';
import { TauntBubble } from '@/components/TauntBubble';
import { Text } from '@/components/Text';
import { ToastProvider, useToast, type ToastOptions } from '@/components/Toast';
import { Layout, Spacing } from '@/theme';
import { useReducedMotion } from '@/utils/animation';

/** What the /health probe says; the real hook would poll the network. */
const mockConnection = { online: true, checked: true, longOffline: false };

jest.mock('@/hooks/useConnection', () => ({
  useConnection: () => ({ ...mockConnection, lastOkAt: null, retry: () => {} }),
}));

/** Who is signed in, as the strip reads it. */
const mockAuth: { token: string | null } = { token: 'token' };

jest.mock('@/store/auth', () => ({
  useAuth: (selector: (state: { token: string | null }) => unknown) => selector({ token: mockAuth.token }),
}));

jest.mock('expo-router', () => ({ router: { push: jest.fn() } }));

// The JS driver, so a test can read where a fade got to (the native one runs off the JS thread).
jest.mock('@/utils/animation', () => ({ ...jest.requireActual('@/utils/animation'), USE_NATIVE_DRIVER: false }));

/** Collects every string rendered anywhere in the tree. */
function textIn(node: unknown): string[] {
  if (typeof node === 'string') return [node];
  if (typeof node === 'number') return [String(node)];
  if (Array.isArray(node)) return node.flatMap(textIn);
  if (node && typeof node === 'object' && 'children' in node) {
    return textIn((node as { children: unknown }).children);
  }
  return [];
}

describe('TauntBubble', () => {
  it('renders the title, body and sender', () => {
    let tree: ReactTestRenderer;
    act(() => {
      tree = create(
        <TauntBubble
          title="KOYDUM MU?"
          body="Mustafa sana sapır sapır sapladı 🍆 12.430 adım karşısında 4.201 adım."
          fromName="Mustafa"
          fromEmoji="🍆"
          timeLabel="az önce"
          loud
        />
      );
    });
    const strings = textIn(tree!.toJSON()).join(' ');
    expect(strings).toContain('KOYDUM MU?');
    expect(strings).toContain('12.430');
    expect(strings).toContain('Mustafa');
    expect(strings).toContain('az önce');
  });

  it('renders without a sender', () => {
    let tree: ReactTestRenderer;
    act(() => {
      tree = create(<TauntBubble title="Sonuç geldi!" body="Rövanş?" />);
    });
    expect(textIn(tree!.toJSON()).join(' ')).toContain('SONUÇ GELDİ!');
  });
});

describe('Chip', () => {
  /** the native views a screen reader would announce as buttons */
  const buttonsIn = (tree: ReactTestRenderer) =>
    tree.root.findAll((node) => typeof node.type === 'string' && node.props.accessibilityRole === 'button');

  it('shows the label and icon', () => {
    let tree: ReactTestRenderer;
    act(() => {
      tree = create(<Chip label="ÖNDESİN" icon="🔥" filled color="#2EE59D" />);
    });
    const strings = textIn(tree!.toJSON()).join(' ');
    expect(strings).toContain('ÖNDESİN');
    expect(strings).toContain('🔥');
    // nothing to press, so nothing announced as a button
    expect(buttonsIn(tree!)).toHaveLength(0);
  });

  it('reaches past its 22-27 dp to a fingertip, and says when it is the chosen one', () => {
    let tree: ReactTestRenderer;
    act(() => {
      tree = create(<Chip label="7 gün" selected onPress={() => {}} />);
    });
    const [button] = buttonsIn(tree!);
    // A chip row's gap (Spacing.sm, both ways) holds one chip's slop on one
    // side plus its neighbour's on the other, beside it or in the row below:
    // more and a tap in the overlap goes to the later chip.
    const slop = button!.props.hitSlop as { top: number; bottom: number; left: number; right: number };
    expect(slop.top).toBeGreaterThan(0);
    expect(slop.left).toBeGreaterThan(0);
    expect(slop.top + slop.bottom).toBeLessThanOrEqual(Spacing.sm);
    expect(slop.left + slop.right).toBeLessThanOrEqual(Spacing.sm);
    expect(button!.props.accessibilityState).toMatchObject({ selected: true });
    expect(button!.props.accessibilityLabel).toBe('7 gün');

    act(() => {
      tree!.update(<Chip label="Kanıt ekle" icon="📸" onPress={() => {}} />);
    });
    const [plain] = buttonsIn(tree!);
    expect(plain!.props.accessibilityState).toMatchObject({ selected: false });
    expect(plain!.props.accessibilityLabel).toBe('📸 Kanıt ekle');
  });
});

describe('SegmentedControl', () => {
  it('answers a tap anywhere on its 44 dp pill, and says which one is chosen', () => {
    const onChange = jest.fn();
    let tree!: ReactTestRenderer;
    act(() => {
      tree = create(
        <SegmentedControl
          options={[
            { value: 15, label: '15 dk' },
            { value: 25, label: '25 dk' },
            { value: 45, label: '45 dk' },
          ]}
          value={25}
          onChange={onChange}
        />
      );
    });
    type Slop = { top: number; bottom: number; left: number; right: number };
    const flat = (node: ReactTestInstance) =>
      (StyleSheet.flatten(node.props.style) ?? {}) as {
        flexDirection?: string;
        minHeight: number;
        padding: number;
        borderWidth: number;
        gap: number;
      };
    const buttons = tree.root.findAll((node) => typeof node.type === 'string' && node.props.accessibilityRole === 'button');
    const pill = flat(tree.root.find((node) => typeof node.type === 'string' && flat(node).flexDirection === 'row'));
    const rim = pill.padding + pill.borderWidth;
    const slops = buttons.map((button) => button.props.hitSlop as Slop);

    expect(buttons).toHaveLength(3);
    buttons.forEach((button, index) => {
      // a segment answered 32 dp of the 40 dp pill: a tap near its edge kept the old choice
      expect(flat(button).minHeight + slops[index]!.top + slops[index]!.bottom).toBeGreaterThanOrEqual(44);
      // never past the pill (iOS ignores slop outside a parent its children do not overflow)
      expect(slops[index]!.top).toBe(rim);
      expect(slops[index]!.bottom).toBe(rim);
    });
    expect(slops[0]!.left).toBe(rim);
    expect(slops[2]!.right).toBe(rim);
    // neighbours meet in the gap and never overlap: the later one would take the tap
    expect(slops[0]!.right + slops[1]!.left).toBeLessThanOrEqual(pill.gap);
    expect(slops[1]!.right + slops[2]!.left).toBeLessThanOrEqual(pill.gap);
    expect(buttons.map((button) => button.props.accessibilityState.selected)).toEqual([false, true, false]);

    // the Pressable around the last segment's native view
    let pressable = buttons[2]!.parent;
    while (pressable && typeof pressable.props.onPress !== 'function') pressable = pressable.parent;
    act(() => {
      pressable!.props.onPress();
    });
    expect(onChange).toHaveBeenCalledWith(45);
  });
});

describe('Button', () => {
  it('keeps a long label inside its pill: the label gives way, the icon does not', () => {
    let tree: ReactTestRenderer;
    act(() => {
      // half the Kankalar invite card, where "BAĞLANTIYI KOPYALA" ran under "PAYLAŞ"
      tree = create(<Button title="Bağlantıyı kopyala" icon="📋" size="sm" variant="secondary" onPress={() => {}} />);
    });
    const flat = (node: ReactTestInstance) =>
      (StyleSheet.flatten(node.props.style as never) ?? {}) as {
        flexShrink?: number;
        maxWidth?: string;
        flexDirection?: string;
        textAlign?: string;
      };
    const hostText = (text: string) =>
      tree!.root.find((node) => typeof node.type === 'string' && node.props.children === text);

    const label = hostText('BAĞLANTIYI KOPYALA');
    // a second line, centred, before any "…": one line cut "BİR DAHA SAPLAYALIM 🍆" at 360 dp
    expect(label.props.numberOfLines).toBe(2);
    expect(flat(label).textAlign).toBe('center');
    expect(flat(label).flexShrink).toBe(1);
    expect(flat(hostText('📋')).flexShrink).toBe(0);
    // the row is what the pill centres; uncapped it takes the label's whole width
    const row = tree!.root.find((node) => typeof node.type === 'string' && flat(node).flexDirection === 'row');
    expect(flat(row).maxWidth).toBe('100%');
  });
});

describe('Input', () => {
  /** What a screen reader says for the field itself: its name, then its hint. */
  function spoken(element: ReactElement): { name: unknown; hint: unknown } {
    let tree: ReactTestRenderer;
    act(() => {
      tree = create(element);
    });
    const field = tree!.root.findByType(TextInput);
    return { name: field.props.accessibilityLabel, hint: field.props.accessibilityHint };
  }

  it('is named by its label, not its placeholder, and reads the line under it as its hint', () => {
    const hint = 'Kankalar seni bu adla bulacak.';
    expect(spoken(<Input label="Kullanıcı adı" placeholder="mustafa" hint={hint} />)).toEqual({
      name: 'Kullanıcı adı',
      hint,
    });
    // an error takes the hint's place, under the field and in what is said
    const error = 'Şifre en az 6 karakter olmalı.';
    expect(spoken(<Input label="Şifre" placeholder="••••••" hint={hint} error={error} />)).toEqual({
      name: 'Şifre',
      hint: error,
    });
  });

  it('takes its name from the caller where the label is drawn outside it', () => {
    expect(spoken(<Input placeholder="0" suffix="adım" accessibilityLabel="Değer (adım)" />)).toEqual({
      name: 'Değer (adım)',
      hint: undefined,
    });
  });
});

describe('keyboard avoidance', () => {
  const SAFE_AREA = {
    frame: { x: 0, y: 0, width: 390, height: 844 },
    insets: { top: 24, left: 0, right: 0, bottom: 48 },
  };

  let os: jest.ReplaceProperty<typeof Platform.OS> | null = null;
  afterEach(() => {
    os?.restore();
    os = null;
  });

  /** behavior and offset of every KeyboardAvoidingView the element renders */
  function avoiders(element: ReactElement): { behavior?: string; keyboardVerticalOffset?: number }[] {
    let tree!: ReactTestRenderer;
    act(() => {
      tree = create(<SafeAreaProvider initialMetrics={SAFE_AREA}>{element}</SafeAreaProvider>);
    });
    const found = tree.root
      .findAllByType(KeyboardAvoidingView)
      .map(({ props }) => ({ behavior: props.behavior, keyboardVerticalOffset: props.keyboardVerticalOffset }));
    act(() => {
      tree.unmount();
    });
    return found;
  }

  const screen = (
    <Screen keyboard>
      <Text>Şifre</Text>
    </Screen>
  );
  const sheet = (
    <Sheet visible onClose={() => {}} title="Şifreni değiştir">
      <Text>Şifre</Text>
    </Sheet>
  );

  // Android is edge-to-edge, so the window no longer shrinks for the keyboard:
  // without 'padding' the fields and the sheets stayed under it
  it('pads a form and a sheet clear of the keyboard on Android', () => {
    os = jest.replaceProperty(Platform, 'OS', 'android');
    // the frame is already measured below insets.top; adding it again lifted the form too far
    expect(avoiders(screen)).toStrictEqual([{ behavior: 'padding', keyboardVerticalOffset: 0 }]);
    expect(avoiders(sheet)).toStrictEqual([{ behavior: 'padding', keyboardVerticalOffset: undefined }]);
  });

  it('keeps the iOS offset for the page-sheet modals', () => {
    expect(Platform.OS).toBe('ios');
    expect(avoiders(screen)).toStrictEqual([{ behavior: 'padding', keyboardVerticalOffset: 24 }]);
    expect(avoiders(sheet)).toStrictEqual([{ behavior: 'padding', keyboardVerticalOffset: undefined }]);
  });

  it('leaves the web to the browser', () => {
    os = jest.replaceProperty(Platform, 'OS', 'web');
    expect(avoiders(screen)).toStrictEqual([{ behavior: undefined, keyboardVerticalOffset: 0 }]);
    expect(avoiders(sheet)).toStrictEqual([{ behavior: undefined, keyboardVerticalOffset: undefined }]);
  });
});

describe('Screen and the navigation bar', () => {
  // a Samsung with the 3-button bar: 48 dp of the window sit under Back/Home/Recents
  const SAFE_AREA = {
    frame: { x: 0, y: 0, width: 360, height: 640 },
    insets: { top: 24, left: 0, right: 0, bottom: 48 },
  };

  /** the bottom padding of the screen's body and, when it scrolls, of the scroll content */
  function bottomsOf(element: ReactElement): { body?: unknown; scroll?: unknown } {
    let tree!: ReactTestRenderer;
    act(() => {
      tree = create(<SafeAreaProvider initialMetrics={SAFE_AREA}>{element}</SafeAreaProvider>);
    });
    const [body] = tree.root.findAll(
      (node) => typeof node.type === 'string' && StyleSheet.flatten(node.props.style)?.maxWidth === Layout.maxWidth
    );
    const [scroller] = tree.root.findAllByType(ScrollView);
    const found = {
      body: StyleSheet.flatten(body!.props.style).paddingBottom,
      scroll: scroller ? StyleSheet.flatten(scroller.props.contentContainerStyle).paddingBottom : undefined,
    };
    act(() => {
      tree.unmount();
    });
    return found;
  }

  it('lifts the end of a screen above the bar when asked', () => {
    expect(bottomsOf(<Screen safeBottom><View /></Screen>)).toStrictEqual({ body: 48, scroll: undefined });
    // a scroll screen pads its content, so it still slides under the bar on the way
    expect(bottomsOf(<Screen scroll safeBottom><View /></Screen>)).toStrictEqual({ body: 0, scroll: Spacing.xxl + 48 });
    expect(bottomsOf(<Screen scroll safeBottom bottomInset={Spacing.xxl}><View /></Screen>)).toStrictEqual({
      body: Spacing.xxl,
      scroll: Spacing.xxl + 48,
    });
  });

  // a tab screen gets the same inset, and its tab bar already stands on it
  it('leaves every other screen as it was', () => {
    expect(bottomsOf(<Screen><View /></Screen>)).toStrictEqual({ body: 0, scroll: undefined });
    expect(bottomsOf(<Screen scroll><View /></Screen>)).toStrictEqual({ body: 0, scroll: Spacing.xxl });
    expect(bottomsOf(<Screen onRefresh={() => {}} bottomInset={Spacing.xxl}><View /></Screen>)).toStrictEqual({
      body: Spacing.xxl,
      scroll: Spacing.xxl,
    });
  });
});

describe('ProgressBar', () => {
  it('clamps the fill between 0 and 100 percent', () => {
    const widths: string[] = [];
    for (const value of [-1, 0, 0.5, 1, 4, Number.NaN]) {
      let tree: ReactTestRenderer;
      act(() => {
        tree = create(<ProgressBar value={value} />);
      });
      const json = tree!.toJSON() as { children?: { props?: { style?: { width?: string } } }[] } | null;
      widths.push(json?.children?.[0]?.props?.style?.width ?? '');
    }
    expect(widths).toEqual(['0%', '0%', '50%', '100%', '100%', '0%']);
  });
});

describe('Standings: a rival whose phone went quiet', () => {
  const NOW = Date.parse('2026-09-08T18:00:00Z');
  const person = (id: string, name: string, rank: number, lastSyncAt: string | null) => ({
    user: { id, username: id, displayName: name, avatarEmoji: '🔥', createdAt: '2026-09-01T00:00:00.000Z' },
    status: 'accepted' as const,
    score: 10000 - rank * 1000,
    days: 2,
    rank,
    lastEntryAt: null,
    isWinner: false,
    lastSyncAt,
  });
  // Mustafa reads at 18:00: Ali's phone last spoke at noon, Veli's two days ago, Cem's at 16:30
  const participants = [
    person('me', 'Mustafa', 1, '2026-09-08T09:00:00Z'),
    person('ali', 'Ali', 2, '2026-09-08T12:00:00Z'),
    person('veli', 'Veli', 3, '2026-09-06T15:00:00Z'),
    person('cem', 'Cem', 4, '2026-09-08T16:30:00Z'),
  ];

  function linesAt(freshness?: { now: number; level: 1 | 2 | 3 }): string {
    let tree: ReactTestRenderer;
    act(() => {
      tree = create(<Standings participants={participants} type={undefined} meId="me" freshness={freshness} />);
    });
    return textIn(tree!.toJSON()).join(' ');
  }

  it('words it at every level, in hours and then in days', () => {
    const polite = linesAt({ now: NOW, level: 1 });
    expect(polite).toContain('Telefonundan 6 saattir veri gelmedi');
    expect(polite).toContain('Telefonundan 2 gündür veri gelmedi');
    const crude = linesAt({ now: NOW, level: 3 });
    expect(crude).toContain('Telefonu 6 saattir ölü, bu sayı bayat');
    // Cem synced 90 minutes ago; my own row never says it
    expect(crude.match(/ölü/g)).toHaveLength(2);
  });

  it('says nothing where the çelınc is not running (home card, results)', () => {
    expect(linesAt()).not.toMatch(/Telefon/);
  });
});

describe('Standings to a screen reader', () => {
  const NOW = Date.parse('2026-09-08T18:00:00Z');
  const STEPS = getChallengeType('adim_yarisi');
  const person = (id: string, name: string, rank: number, score: number, extra: Partial<ParticipantView> = {}) => ({
    user: { id, username: id, displayName: name, avatarEmoji: '🔥', createdAt: '2026-09-01T00:00:00.000Z' },
    status: 'accepted' as const,
    score,
    days: 2,
    rank,
    lastEntryAt: null,
    isWinner: false,
    ...extra,
  });

  /** A rival's row is one button, and its label is all a screen reader says of it. */
  function rows(element: ReactElement): { label: unknown; hint: unknown }[] {
    let tree: ReactTestRenderer;
    act(() => {
      tree = create(element);
    });
    return tree!.root
      .findAll((node) => typeof node.type === 'string' && node.props.accessibilityRole === 'button')
      .map((node) => ({ label: node.props.accessibilityLabel, hint: node.props.accessibilityHint }));
  }

  it("reads a rival's rank, score, clock and silent phone, not just whose profile it opens", () => {
    // Veli leads on Tokyo time and his phone went quiet two days ago; Cem has not answered yet
    const participants = [
      person('veli', 'Veli', 1, 12430, { lastSyncAt: '2026-09-06T15:00:00Z', timezone: 'Asia/Tokyo' }),
      person('me', 'Mustafa', 2, 4201, { lastSyncAt: '2026-09-08T17:00:00Z' }),
      person('cem', 'Cem', 0, 0, { status: 'invited' }),
    ];
    expect(
      rows(
        <Standings
          participants={participants}
          type={STEPS}
          meId="me"
          onPressUser={() => {}}
          freshness={{ now: NOW, level: 2 }}
          zone="Europe/Istanbul"
        />
      )
    ).toEqual([
      {
        label: '1., Veli, 12.430 adım, Tokyo saati, Telefonu 2 gündür ses vermiyor, sayı eski olabilir',
        hint: 'Profilini açar',
      },
      // my own row opens nothing, so it is no button
      { label: 'Cem, bekliyor', hint: 'Profilini açar' },
    ]);
  });

  it('reads the final table by rank where it shows a medal', () => {
    const participants = [
      person('veli', 'Veli', 1, 12430, { isWinner: true }),
      person('me', 'Mustafa', 2, 4201),
      person('cem', 'Cem', 3, 900),
    ];
    expect(
      rows(<Standings participants={participants} type={STEPS} meId="me" finished onPressUser={() => {}} />).map(
        (row) => row.label
      )
    ).toEqual(['1., Veli, 12.430 adım', '3., Cem, 900 adım']);
  });
});

describe('formatRemaining', () => {
  it('drops to the biggest two units', () => {
    expect(formatRemaining(2 * 86400_000 + 4 * 3600_000)).toBe('2g 4sa');
    expect(formatRemaining(3 * 3600_000 + 12 * 60_000)).toBe('3sa 12dk');
    expect(formatRemaining(90_000)).toBe('1dk 30sn');
    expect(formatRemaining(9_000)).toBe('9sn');
    expect(formatRemaining(-5)).toBe('0sn');
  });
});

describe('Text line height fits the font size', () => {
  function styleOf(element: React.ReactElement): { fontSize?: number; lineHeight?: number } {
    let node!: ReactTestRenderer;
    act(() => {
      node = create(element);
    });
    const rendered = node.toJSON() as unknown as { props: { style: unknown } };
    return StyleSheet.flatten(rendered.props.style as never) as {
      fontSize?: number;
      lineHeight?: number;
    };
  }

  it('grows the line box when a style bumps fontSize and says nothing else', () => {
    const style = styleOf(<Text style={{ fontSize: 36 }}>KOY123</Text>);
    expect(style.fontSize).toBe(36);
    // the inherited body line height (22.4) would slice the glyphs in half
    expect(style.lineHeight).toBeGreaterThanOrEqual(36);
  });

  it('leaves an explicit lineHeight alone', () => {
    const style = styleOf(<Text style={{ fontSize: 36, lineHeight: 60 }}>KOY123</Text>);
    expect(style.lineHeight).toBe(60);
  });

  it('keeps every variant roomy enough for Turkish caps (\u0130, \u011e, \u015e)', () => {
    for (const variant of ['giant', 'huge', 'big', 'title', 'lead', 'body'] as const) {
      const style = styleOf(<Text variant={variant}>ÇELİNÇ ĞİŞ</Text>);
      const ratio = (style.lineHeight ?? 0) / (style.fontSize ?? 1);
      expect({ variant, ok: ratio >= 1.15 }).toEqual({ variant, ok: true });
    }
  });
});

describe('a toast raised while a sheet is open', () => {
  const SAFE_AREA = {
    frame: { x: 0, y: 0, width: 390, height: 844 },
    insets: { top: 24, left: 0, right: 0, bottom: 48 },
  };

  function Raise({ label, title }: { label: string; title: string }) {
    const toast = useToast();
    return (
      <Pressable accessibilityLabel={label} onPress={() => toast({ title, kind: 'danger' })}>
        <Text>{label}</Text>
      </Pressable>
    );
  }

  function Harness({ report, more = false }: { report: boolean; more?: boolean }) {
    return (
      <SafeAreaProvider initialMetrics={SAFE_AREA}>
        <ToastProvider>
          <Raise label="Ekranda" title="Şikayet alındı" />
          <Sheet visible={more} onClose={() => {}} title="Ali" scroll={false}>
            <Raise label="Menüde" title="Kopyalandı" />
          </Sheet>
          <Sheet visible={report} onClose={() => {}} title="Şikayet et">
            <Raise label="Gönder" title="Sebep yaz" />
          </Sheet>
        </ToastProvider>
      </SafeAreaProvider>
    );
  }

  let tree: ReactTestRenderer | null = null;
  afterEach(() => {
    act(() => tree?.unmount());
    tree = null;
  });

  const press = (label: string) =>
    act(() => {
      tree!.root.find((node) => typeof node.type !== 'string' && node.props.accessibilityLabel === label).props.onPress();
    });
  /** native text nodes that print exactly this, under `root` */
  const printed = (root: ReactTestInstance, text: string) =>
    root.findAll((node) => typeof node.type === 'string' && node.props.children === text);
  const modals = () => tree!.root.findAllByType(Modal);

  // A Sheet is an RN Modal, a window of its own: the root tree's toast sat
  // under its scrim, so "Sebep yaz" or "Fotoğraf gitmedi" never showed
  it('draws the toast inside the open sheet, once', () => {
    act(() => {
      tree = create(<Harness report />);
    });
    press('Gönder');
    const [, reportSheet] = modals();
    expect(printed(reportSheet!, 'Sebep yaz')).toHaveLength(1);
    expect(printed(tree!.root, 'Sebep yaz')).toHaveLength(1);
  });

  it('goes back to the app once the sheet is closed', () => {
    act(() => {
      tree = create(<Harness report />);
    });
    press('Gönder');
    act(() => tree!.update(<Harness report={false} />));
    // still on screen for the rest of its time, now drawn by the app
    expect(printed(tree!.root, 'Sebep yaz')).toHaveLength(1);

    press('Ekranda');
    expect(printed(tree!.root, 'Şikayet alındı')).toHaveLength(1);
    expect(printed(tree!.root, 'Sebep yaz')).toHaveLength(0);
    for (const modal of modals()) expect(printed(modal, 'Şikayet alındı')).toHaveLength(0);
  });

  it('is drawn by the sheet opened last, and by the one below when that closes', () => {
    act(() => {
      tree = create(<Harness report={false} more />);
    });
    act(() => tree!.update(<Harness report more />));
    press('Gönder');
    const [moreSheet, reportSheet] = modals();
    expect(printed(reportSheet!, 'Sebep yaz')).toHaveLength(1);
    expect(printed(moreSheet!, 'Sebep yaz')).toHaveLength(0);

    act(() => tree!.update(<Harness report={false} more />));
    expect(printed(modals()[0]!, 'Sebep yaz')).toHaveLength(1);
    expect(printed(tree!.root, 'Sebep yaz')).toHaveLength(1);
  });

  /** The report sheet's own flow: an empty reason is refused, a sent one closes it. */
  function ReportFlow() {
    const [open, setOpen] = useState(true);
    const toast = useToast();
    return (
      <Sheet visible={open} onClose={() => setOpen(false)} title="Şikayet et">
        <Pressable accessibilityLabel="Boş gönder" onPress={() => toast({ title: 'Sebep yaz', kind: 'danger' })} />
        <Pressable
          accessibilityLabel="Gönder"
          onPress={() => {
            setOpen(false);
            toast({ title: 'Şikayet alındı', kind: 'success' });
          }}
        />
      </Sheet>
    );
  }

  // Animated stops a running fade once the last view on its value goes away,
  // and closing the sheet moves the toast from the sheet's view to the app's.
  // On a phone the old view lets go (in a microtask) before the app's view
  // takes over (a later task), so the "Şikayet alındı" raised in the same tap
  // stayed at opacity 0. act() would flush both commits before that
  // microtask, so this runs on React's own scheduler, as the app does.
  it('finishes its fade in the view that draws it next', async () => {
    act(() => {
      tree = create(
        <SafeAreaProvider initialMetrics={SAFE_AREA}>
          <ToastProvider>
            <ReportFlow />
          </ToastProvider>
        </SafeAreaProvider>
      );
    });
    const tap = (label: string) =>
      tree!.root.find((node) => typeof node.type !== 'string' && node.props.accessibilityLabel === label).props.onPress();
    /** the toast's own opacity, read from its Animated.Value */
    const opacityOf = (title: string) =>
      tree!.root
        .findAll(
          (node) =>
            typeof node.type !== 'string' &&
            typeof StyleSheet.flatten(node.props.style)?.opacity === 'object' &&
            printed(node, title).length > 0
        )
        // the value's current number (an internal of Animated, not in its types)
        .map((node) => (StyleSheet.flatten(node.props.style).opacity as unknown as { __getValue(): number }).__getValue());
    const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

    const actEnvironment = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
    actEnvironment.IS_REACT_ACT_ENVIRONMENT = false;
    try {
      tap('Boş gönder');
      await wait(400);
      expect(opacityOf('Sebep yaz')).toEqual([1]);
      tap('Gönder');
      await wait(600);
      expect(opacityOf('Şikayet alındı')).toEqual([1]);
    } finally {
      actEnvironment.IS_REACT_ACT_ENVIRONMENT = true;
    }
  });
});

describe('a toast and a screen reader', () => {
  const SAFE_AREA = {
    frame: { x: 0, y: 0, width: 390, height: 844 },
    insets: { top: 24, left: 0, right: 0, bottom: 48 },
  };
  const announced = AccessibilityInfo.announceForAccessibilityWithOptions as jest.Mock;
  const screenReaderOn = AccessibilityInfo.isScreenReaderEnabled as jest.Mock;

  function Raise({ label, options }: { label: string; options: ToastOptions }) {
    const toast = useToast();
    return <Pressable accessibilityLabel={label} onPress={() => toast(options)} />;
  }

  let tree: ReactTestRenderer | null = null;
  afterEach(() => {
    act(() => tree?.unmount());
    tree = null;
    announced.mockReset();
    jest.useRealTimers();
  });

  function render(...raises: { label: string; options: ToastOptions }[]) {
    act(() => {
      tree = create(
        <SafeAreaProvider initialMetrics={SAFE_AREA}>
          <ToastProvider>
            {raises.map((raise) => (
              <Raise key={raise.label} {...raise} />
            ))}
          </ToastProvider>
        </SafeAreaProvider>
      );
    });
  }
  const press = (label: string) =>
    tree!.root.find((node) => typeof node.type !== 'string' && node.props.accessibilityLabel === label).props.onPress();
  const shows = (text: string) =>
    tree!.root.findAll((node) => typeof node.type === 'string' && node.props.children === text).length > 0;
  /** The step permission's way to the system switch: no other button leads there. */
  const SETTINGS_TOAST: ToastOptions = {
    title: 'Adım izni verilmedi',
    body: 'Dokun, ayarları açayım.',
    kind: 'danger',
    durationMs: 8000,
    onPress: () => {},
  };

  // VoiceOver and TalkBack only read what their focus lands on: "Sıraya alındı"
  // came up after "Kaydet" and nobody using one heard whether the entry went
  it('reads a toast out as it comes up, after whatever is being said', () => {
    render(
      { label: 'Kaydet', options: { title: 'Sıraya alındı', body: '3 bardak · bağlantı gelince gönderilecek.', kind: 'info' } },
      { label: 'Kopyala', options: { title: 'Kopyalandı', kind: 'success' } }
    );
    act(() => press('Kaydet'));
    expect(announced).toHaveBeenLastCalledWith('Sıraya alındı. 3 bardak · bağlantı gelince gönderilecek.', { queue: true });
    act(() => press('Kopyala'));
    expect(announced).toHaveBeenLastCalledWith('Kopyalandı', { queue: true });
  });

  // react-native-web has no such call: made there, it would throw out of every toast()
  it('says nothing on the web, and still shows the toast', () => {
    const os = jest.replaceProperty(Platform, 'OS', 'web');
    announced.mockImplementation(() => {
      throw new TypeError('announceForAccessibilityWithOptions is not a function');
    });
    try {
      render({ label: 'Kopyala', options: { title: 'Kopyalandı', kind: 'success' } });
      act(() => press('Kopyala'));
      expect(shows('Kopyalandı')).toBe(true);
      expect(announced).not.toHaveBeenCalled();
    } finally {
      os.restore();
    }
  });

  // last in the swipe order, it was gone after its 8 s before anybody got there
  it('keeps a toast with an action up for a minute while a screen reader is on', async () => {
    jest.useFakeTimers();
    screenReaderOn.mockResolvedValueOnce(true);
    render({ label: 'İzin ver', options: SETTINGS_TOAST });
    act(() => press('İzin ver'));
    await act(async () => {});

    act(() => jest.advanceTimersByTime(30_000));
    expect(shows('Adım izni verilmedi')).toBe(true);
    act(() => jest.advanceTimersByTime(30_500));
    expect(shows('Adım izni verilmedi')).toBe(false);
  });

  it('keeps every toast to its own time while none is on', async () => {
    jest.useFakeTimers();
    render({ label: 'İzin ver', options: SETTINGS_TOAST });
    act(() => press('İzin ver'));
    await act(async () => {});

    act(() => jest.advanceTimersByTime(7_500));
    expect(shows('Adım izni verilmedi')).toBe(true);
    act(() => jest.advanceTimersByTime(1_000));
    expect(shows('Adım izni verilmedi')).toBe(false);
  });

  it('leaves a newer toast its own time', async () => {
    jest.useFakeTimers();
    screenReaderOn.mockResolvedValueOnce(true);
    render({ label: 'İzin ver', options: SETTINGS_TOAST }, { label: 'Kopyala', options: { title: 'Kopyalandı', kind: 'success' } });
    // up before the screen reader's answer for the first one came
    act(() => {
      press('İzin ver');
      press('Kopyala');
    });
    await act(async () => {});

    act(() => jest.advanceTimersByTime(4_700));
    expect(shows('Kopyalandı')).toBe(false);
  });

  /** The toast's own frame (the host view the toast's touch setting lands on) and its button. */
  const toastFrame = () =>
    tree!.root.findAll((node) => typeof node.type === 'string' && typeof node.props.pointerEvents === 'string')[0]!;
  const toastButton = () =>
    toastFrame().findAll((node) => typeof node.type !== 'string' && node.props.accessibilityRole === 'button')[0]!;

  // VoiceOver answers a double-tap by tapping the middle of what it has in
  // focus: "Geri" under a toast held a minute ran the toast's action and opened
  // the phone's settings instead of going back
  it('takes no touch while a screen reader is on, and holds its minute below the header', async () => {
    jest.useFakeTimers();
    screenReaderOn.mockResolvedValueOnce(true);
    render({ label: 'İzin ver', options: SETTINGS_TOAST });
    act(() => press('İzin ver'));
    await act(async () => {});

    expect(toastFrame().props.pointerEvents).toBe('none');
    expect(StyleSheet.flatten(toastFrame().props.style).top).toBe(SAFE_AREA.insets.top + Layout.headerHeight + Spacing.sm);
  });

  it('runs its action on its own double-tap and goes on the escape scrub, without a touch', async () => {
    jest.useFakeTimers();
    const onPress = jest.fn();
    screenReaderOn.mockImplementation(() => Promise.resolve(true));
    try {
      render({ label: 'İzin ver', options: { ...SETTINGS_TOAST, onPress } }, { label: 'Kopyala', options: { title: 'Kopyalandı', kind: 'success' } });
      act(() => press('İzin ver'));
      await act(async () => {});
      act(() => toastButton().props.onAccessibilityTap());
      expect(onPress).toHaveBeenCalledTimes(1);
      act(() => jest.advanceTimersByTime(500));
      expect(shows('Adım izni verilmedi')).toBe(false);

      // a toast without an action takes no touch either, and keeps its place and time
      act(() => press('Kopyala'));
      await act(async () => {});
      expect(toastFrame().props.pointerEvents).toBe('none');
      expect(StyleSheet.flatten(toastFrame().props.style).top).toBe(SAFE_AREA.insets.top + Spacing.sm);
      act(() => toastButton().props.onAccessibilityEscape());
      act(() => jest.advanceTimersByTime(500));
      expect(shows('Kopyalandı')).toBe(false);
    } finally {
      screenReaderOn.mockImplementation(() => Promise.resolve(false));
    }
  });

  it('takes its own touch, at the top, while none is on', async () => {
    jest.useFakeTimers();
    render({ label: 'İzin ver', options: SETTINGS_TOAST });
    act(() => press('İzin ver'));
    await act(async () => {});

    expect(toastFrame().props.pointerEvents).toBe('box-none');
    expect(StyleSheet.flatten(toastFrame().props.style).top).toBe(SAFE_AREA.insets.top + Spacing.sm);
  });

  // TalkBack presses the view in focus through that view's own click, with no
  // touch for a toast to take, and finds what is under a finger by a hover a
  // view that takes no touch is never asked about: there the toast could only
  // be swiped to, and nothing was gained for "Geri"
  it('still takes its touch under TalkBack, and holds its minute below the header', async () => {
    jest.useFakeTimers();
    const os = jest.replaceProperty(Platform, 'OS', 'android');
    const onPress = jest.fn();
    screenReaderOn.mockResolvedValueOnce(true);
    try {
      render({ label: 'İzin ver', options: { ...SETTINGS_TOAST, onPress } });
      act(() => press('İzin ver'));
      await act(async () => {});

      expect(toastFrame().props.pointerEvents).toBe('box-none');
      expect(StyleSheet.flatten(toastFrame().props.style).top).toBe(SAFE_AREA.insets.top + Layout.headerHeight + Spacing.sm);
      act(() => jest.advanceTimersByTime(30_000));
      expect(shows('Adım izni verilmedi')).toBe(true);
      // its double-tap arrives as the button's own press
      act(() => toastButton().props.onPress());
      expect(onPress).toHaveBeenCalledTimes(1);
    } finally {
      os.restore();
    }
  });

  /** Switches the screen reader, as the provider drawn last hears of it. */
  const switchScreenReader = (on: boolean) => {
    const listening = (AccessibilityInfo.addEventListener as jest.Mock).mock.calls.filter(
      ([event]) => event === 'screenReaderChanged'
    ) as [string, (on: boolean) => void][];
    listening[listening.length - 1]![1](on);
  };

  // A friend who sees takes the phone over and switches VoiceOver off: the
  // toast took no touch for a reader that was gone, and for the rest of its
  // minute a tap on it went to whatever lay under it
  it('takes its touch again, in its place and on its own time, once the screen reader is switched off', async () => {
    jest.useFakeTimers();
    screenReaderOn.mockResolvedValueOnce(true);
    render({ label: 'İzin ver', options: SETTINGS_TOAST });
    act(() => press('İzin ver'));
    await act(async () => {});
    act(() => jest.advanceTimersByTime(20_000));
    expect(toastFrame().props.pointerEvents).toBe('none');

    act(() => switchScreenReader(false));
    expect(toastFrame().props.pointerEvents).toBe('box-none');
    expect(StyleSheet.flatten(toastFrame().props.style).top).toBe(SAFE_AREA.insets.top + Spacing.sm);
    act(() => jest.advanceTimersByTime(7_500));
    expect(shows('Adım izni verilmedi')).toBe(true);
    act(() => jest.advanceTimersByTime(1_000));
    expect(shows('Adım izni verilmedi')).toBe(false);
  });

  // Switched on with the toast already up: it lay at the top over "Geri" and
  // took touches for what was left of its 8 s, the very thing it must not do
  // under VoiceOver
  it('is the screen reader\'s from the moment one is switched on with it up', async () => {
    jest.useFakeTimers();
    render({ label: 'İzin ver', options: SETTINGS_TOAST });
    act(() => press('İzin ver'));
    await act(async () => {});
    act(() => jest.advanceTimersByTime(5_000));
    expect(toastFrame().props.pointerEvents).toBe('box-none');

    act(() => switchScreenReader(true));
    expect(toastFrame().props.pointerEvents).toBe('none');
    expect(StyleSheet.flatten(toastFrame().props.style).top).toBe(SAFE_AREA.insets.top + Layout.headerHeight + Spacing.sm);
    // its minute, from now
    act(() => jest.advanceTimersByTime(59_500));
    expect(shows('Adım izni verilmedi')).toBe(true);
    act(() => jest.advanceTimersByTime(1_000));
    expect(shows('Adım izni verilmedi')).toBe(false);
  });

  // a slip undone: off, and on again inside the toast's own 8 s
  it('is the screen reader\'s again when one is switched off and back on', async () => {
    jest.useFakeTimers();
    screenReaderOn.mockResolvedValueOnce(true);
    render({ label: 'İzin ver', options: SETTINGS_TOAST });
    act(() => press('İzin ver'));
    await act(async () => {});
    act(() => jest.advanceTimersByTime(20_000));

    act(() => switchScreenReader(false));
    act(() => jest.advanceTimersByTime(3_000));
    act(() => switchScreenReader(true));
    expect(toastFrame().props.pointerEvents).toBe('none');
    expect(StyleSheet.flatten(toastFrame().props.style).top).toBe(SAFE_AREA.insets.top + Layout.headerHeight + Spacing.sm);
    // not gone with what was left of its own 8 s
    act(() => jest.advanceTimersByTime(30_000));
    expect(shows('Adım izni verilmedi')).toBe(true);
    act(() => jest.advanceTimersByTime(30_500));
    expect(shows('Adım izni verilmedi')).toBe(false);
  });

  it('gives a toast without an action no minute when one is switched on, only no touch', async () => {
    jest.useFakeTimers();
    render({ label: 'Kopyala', options: { title: 'Kopyalandı', kind: 'success' } });
    act(() => press('Kopyala'));
    await act(async () => {});
    act(() => jest.advanceTimersByTime(1_000));

    act(() => switchScreenReader(true));
    expect(toastFrame().props.pointerEvents).toBe('none');
    expect(StyleSheet.flatten(toastFrame().props.style).top).toBe(SAFE_AREA.insets.top + Spacing.sm);
    // its own 4.2 s from when it came up
    act(() => jest.advanceTimersByTime(3_000));
    expect(shows('Kopyalandı')).toBe(true);
    act(() => jest.advanceTimersByTime(700));
    expect(shows('Kopyalandı')).toBe(false);
  });

  it('holds its minute under TalkBack too when that is switched on with it up, and keeps its touch', async () => {
    jest.useFakeTimers();
    const os = jest.replaceProperty(Platform, 'OS', 'android');
    try {
      render({ label: 'İzin ver', options: SETTINGS_TOAST });
      act(() => press('İzin ver'));
      await act(async () => {});
      act(() => jest.advanceTimersByTime(5_000));

      act(() => switchScreenReader(true));
      expect(toastFrame().props.pointerEvents).toBe('box-none');
      expect(StyleSheet.flatten(toastFrame().props.style).top).toBe(SAFE_AREA.insets.top + Layout.headerHeight + Spacing.sm);
      act(() => jest.advanceTimersByTime(30_000));
      expect(shows('Adım izni verilmedi')).toBe(true);
    } finally {
      os.restore();
    }
  });

  it('does not start the minute over when the screen reader says twice that it is on', async () => {
    jest.useFakeTimers();
    screenReaderOn.mockResolvedValueOnce(true);
    render({ label: 'İzin ver', options: SETTINGS_TOAST });
    act(() => press('İzin ver'));
    await act(async () => {});
    act(() => jest.advanceTimersByTime(40_000));

    act(() => switchScreenReader(true));
    act(() => jest.advanceTimersByTime(19_500));
    expect(shows('Adım izni verilmedi')).toBe(true);
    act(() => jest.advanceTimersByTime(1_000));
    expect(shows('Adım izni verilmedi')).toBe(false);
  });

  it('leaves a toast its time when the screen reader goes off with none held', async () => {
    jest.useFakeTimers();
    render({ label: 'İzin ver', options: SETTINGS_TOAST });
    act(() => press('İzin ver'));
    await act(async () => {});
    act(() => jest.advanceTimersByTime(5_000));

    act(() => switchScreenReader(false));
    expect(toastFrame().props.pointerEvents).toBe('box-none');
    // still its own 8 s from when it came up
    act(() => jest.advanceTimersByTime(2_500));
    expect(shows('Adım izni verilmedi')).toBe(true);
    act(() => jest.advanceTimersByTime(1_000));
    expect(shows('Adım izni verilmedi')).toBe(false);
  });

  // what the screen reader's going changes is the toast now up, not the held one it came over
  it('leaves a toast raised over a held one its own time when the screen reader goes off', async () => {
    jest.useFakeTimers();
    screenReaderOn.mockImplementation(() => Promise.resolve(true));
    try {
      render({ label: 'İzin ver', options: SETTINGS_TOAST }, { label: 'Kopyala', options: { title: 'Kopyalandı', kind: 'success' } });
      act(() => press('İzin ver'));
      await act(async () => {});
      act(() => jest.advanceTimersByTime(10_000));
      act(() => press('Kopyala'));
      await act(async () => {});
      act(() => jest.advanceTimersByTime(1_000));

      act(() => switchScreenReader(false));
      expect(toastFrame().props.pointerEvents).toBe('box-none');
      // not the first one's 8 s from now: its own 4.2 s from when it came up
      act(() => jest.advanceTimersByTime(3_000));
      expect(shows('Kopyalandı')).toBe(true);
      act(() => jest.advanceTimersByTime(700));
      expect(shows('Kopyalandı')).toBe(false);
    } finally {
      screenReaderOn.mockImplementation(() => Promise.resolve(false));
    }
  });

  it('stops listening for the screen reader once it is gone', () => {
    const remove = jest.fn();
    const listen = AccessibilityInfo.addEventListener as jest.Mock;
    listen.mockImplementation((event: string) => ({ remove: event === 'screenReaderChanged' ? remove : jest.fn() }));
    try {
      render({ label: 'Kopyala', options: { title: 'Kopyalandı', kind: 'success' } });
      expect(remove).not.toHaveBeenCalled();
      act(() => tree?.unmount());
      tree = null;
      expect(remove).toHaveBeenCalledTimes(1);
    } finally {
      listen.mockImplementation(() => ({ remove: jest.fn() }));
    }
  });

  // The offline strip pushes every header down by its own height, and the
  // toast, placed by the status bar alone, sat on the back circle it waits
  // lower to keep clear of
  it('waits below the header where the offline strip has pushed it', async () => {
    jest.useFakeTimers();
    mockConnection.online = false;
    screenReaderOn.mockResolvedValueOnce(true);
    const app = () => (
      <SafeAreaProvider initialMetrics={SAFE_AREA}>
        <ToastProvider>
          <OfflineFrame>
            <Raise label="İzin ver" options={SETTINGS_TOAST} />
          </OfflineFrame>
        </ToastProvider>
      </SafeAreaProvider>
    );
    try {
      act(() => {
        tree = create(app());
      });
      const [strip] = tree!.root.findAll(
        (node) => typeof node.type === 'string' && node.props.accessibilityRole === 'button' && !!node.props.onLayout
      );
      act(() => strip!.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 65 } } }));
      act(() => press('İzin ver'));
      await act(async () => {});
      expect(StyleSheet.flatten(toastFrame().props.style).top).toBe(65 + Layout.headerHeight + Spacing.sm);

      // the strip gone, the headers are back under the status bar
      mockConnection.online = true;
      act(() => tree!.update(app()));
      expect(StyleSheet.flatten(toastFrame().props.style).top).toBe(SAFE_AREA.insets.top + Layout.headerHeight + Spacing.sm);
    } finally {
      mockConnection.online = true;
    }
  });

  // A push that came in while the app is open: the phone shows it as a banner
  // too and reads that out, so Ali's poke was heard twice, and the toast then
  // sat over the back circle for a minute although the phone's list has it.
  it('neither reads out nor holds a toast the phone also shows as a banner', async () => {
    jest.useFakeTimers();
    screenReaderOn.mockImplementation(() => Promise.resolve(true));
    try {
      render({
        label: 'Dürt',
        options: { title: 'Dürtüldün', body: 'Ali seni dürttü.', kind: 'info', onPress: () => {}, mirrorsBanner: true },
      });
      act(() => press('Dürt'));
      await act(async () => {});
      expect(announced).not.toHaveBeenCalled();

      act(() => jest.advanceTimersByTime(4_000));
      expect(shows('Dürtüldün')).toBe(true);
      act(() => jest.advanceTimersByTime(500));
      expect(shows('Dürtüldün')).toBe(false);
    } finally {
      screenReaderOn.mockImplementation(() => Promise.resolve(false));
    }
  });
});

describe('a sheet left open when its screen goes out of front', () => {
  /** Just enough of a screen's navigation object: focus and blur listeners. */
  function fakeNavigation() {
    const listeners = new Map<string, Set<() => void>>();
    const navigation = {
      isFocused: () => true,
      addListener: (type: string, callback: () => void) => {
        const set = listeners.get(type) ?? new Set();
        set.add(callback);
        listeners.set(type, set);
        return () => set.delete(callback);
      },
    };
    const emit = (type: string) => act(() => listeners.get(type)?.forEach((callback) => callback()));
    return { navigation, emit };
  }

  function Raise({ label, title }: { label: string; title: string }) {
    const toast = useToast();
    return <Pressable accessibilityLabel={label} onPress={() => toast({ title, kind: 'success' })} />;
  }

  function PokeScreen() {
    const [open, setOpen] = useState(true);
    return (
      <Sheet visible={open} onClose={() => setOpen(false)} title="Ali'ye ne diyelim?">
        <Raise label="Dürt" title="Dürttün" />
      </Sheet>
    );
  }

  let tree: ReactTestRenderer | null = null;
  afterEach(() => {
    act(() => tree?.unmount());
    tree = null;
  });

  // A toast's onPress (or a notification) pushes the next screen with the
  // sheet still open: Android takes the dialog down with the screen, and a
  // sheet still holding the toast layer drew every later toast into it.
  it('closes, and the next screen\'s toasts show again', () => {
    const { navigation, emit } = fakeNavigation();
    act(() => {
      tree = create(
        <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 24, left: 0, right: 0, bottom: 48 } }}>
          <ToastProvider>
            <NavigationContext.Provider value={navigation as never}>
              <PokeScreen />
            </NavigationContext.Provider>
            <Raise label="Sonuç ekranında" title="Rövanş açıldı" />
          </ToastProvider>
        </SafeAreaProvider>
      );
    });
    expect(tree!.root.findByType(Modal).props.visible).toBe(true);

    emit('blur');
    expect(tree!.root.findByType(Modal).props.visible).toBe(false);
    act(() => {
      tree!.root.find((node) => typeof node.type !== 'string' && node.props.accessibilityLabel === 'Sonuç ekranında').props.onPress();
    });
    const printed = (root: ReactTestInstance) =>
      root.findAll((node) => typeof node.type === 'string' && node.props.children === 'Rövanş açıldı');
    expect(printed(tree!.root)).toHaveLength(1);
    expect(printed(tree!.root.findByType(Modal))).toHaveLength(0);
  });
});

describe('the offline strip', () => {
  const SAFE_AREA = {
    frame: { x: 0, y: 0, width: 390, height: 844 },
    insets: { top: 40, left: 0, right: 0, bottom: 20 },
  };

  afterEach(() => {
    Object.assign(mockConnection, { online: true, checked: true, longOffline: false });
    mockAuth.token = 'token';
    delete process.env.EXPO_PUBLIC_KOYDUM_API_URL;
  });

  /** what a screen under the strip would read, and how often it mounted */
  const seen: { insets?: EdgeInsets; mounts: number } = { mounts: 0 };

  function Probe() {
    seen.insets = useSafeAreaInsets();
    useEffect(() => {
      seen.mounts += 1;
    }, []);
    return null;
  }

  function render(): ReactTestRenderer {
    let tree!: ReactTestRenderer;
    act(() => {
      tree = create(
        <SafeAreaProvider initialMetrics={SAFE_AREA}>
          <OfflineFrame>
            <Probe />
          </OfflineFrame>
        </SafeAreaProvider>
      );
    });
    return tree;
  }

  const stripOf = (tree: ReactTestRenderer) =>
    tree.root.findAll((node) => typeof node.type === 'string' && node.props.accessibilityRole === 'button');

  beforeEach(() => {
    seen.insets = undefined;
    seen.mounts = 0;
  });

  // Android is edge-to-edge: a strip at y = 0 sat behind the clock and the
  // cutout, and every screen below left the status bar's room once more
  it('pads itself below the status bar and gives the screens that room back', () => {
    mockConnection.online = false;
    const tree = render();
    const [strip] = stripOf(tree);
    expect(StyleSheet.flatten(strip!.props.style).paddingTop).toBe(46);
    expect(seen.insets).toMatchObject({ top: 0, bottom: 20 });
    act(() => tree.unmount());
  });

  /** the strip's own words, as its one text node holds them */
  const wordsOf = (tree: ReactTestRenderer) => {
    const [strip] = stripOf(tree);
    const [words] = strip!.findAll((node) => typeof node.type === 'string' && typeof node.props.children === 'string');
    return words!;
  };

  // on one line no phone ever got as far as "Adresi düzelt →", the part that
  // says what a tap does, and at a larger font the moved text lost its own
  it('wraps its words instead of cutting the end off', () => {
    mockConnection.online = false;
    const tree = render();
    expect(wordsOf(tree).props.children).toBe(
      'Sunucuya bağlanamıyorum. Girdiklerin kaydedildi, bağlanınca gönderilir. Adresi düzelt →'
    );
    expect(wordsOf(tree).props.numberOfLines).toBeUndefined();

    mockConnection.longOffline = true;
    act(() =>
      tree.update(
        <SafeAreaProvider initialMetrics={SAFE_AREA}>
          <OfflineFrame>
            <Probe />
          </OfflineFrame>
        </SafeAreaProvider>
      )
    );
    expect(wordsOf(tree).props.children).toBe('Adres değişmiş olabilir. Kankandan yeni bağlantıyı iste →');
    expect(wordsOf(tree).props.numberOfLines).toBeUndefined();
    act(() => tree.unmount());
  });

  // shown whole, "Adresi düzelt →" would send a build with its address baked
  // in to an Ayarlar that has no Sunucu card
  it('offers no address to fix on a build that has its own', () => {
    process.env.EXPO_PUBLIC_KOYDUM_API_URL = 'https://koydum.example.com';
    mockConnection.online = false;
    mockConnection.longOffline = true;
    const tree = render();
    expect(wordsOf(tree).props.children).toBe('Sunucuya bağlanamıyorum. Girdiklerin kaydedildi, bağlanınca gönderilir.');
    const [strip] = stripOf(tree);
    expect(strip!.props.accessibilityLabel).toBe('Sunucuya ulaşılamıyor, girdiklerin kaydedildi');
    act(() => tree.unmount());
  });

  // the probe runs only while signed in: a verdict left from before a logout
  // must not sit over the login screen
  it('never shows while signed out', () => {
    mockConnection.online = false;
    mockAuth.token = null;
    const tree = render();
    expect(stripOf(tree)).toHaveLength(0);
    expect(seen.insets).toMatchObject({ top: 40, bottom: 20 });
    act(() => tree.unmount());
  });

  it('leaves the screens alone while the server answers', () => {
    const tree = render();
    expect(stripOf(tree)).toHaveLength(0);
    expect(seen.insets).toMatchObject({ top: 40, bottom: 20 });
    act(() => tree.unmount());
  });

  it('does not remount the screens when it comes and goes', () => {
    const tree = render();
    mockConnection.online = false;
    act(() =>
      tree.update(
        <SafeAreaProvider initialMetrics={SAFE_AREA}>
          <OfflineFrame>
            <Probe />
          </OfflineFrame>
        </SafeAreaProvider>
      )
    );
    expect(stripOf(tree)).toHaveLength(1);
    expect(seen.insets?.top).toBe(0);
    // a remount here would have thrown away the navigation stack
    expect(seen.mounts).toBe(1);
    act(() => tree.unmount());
  });

  // A KeyboardAvoidingView measures its frame against its parent, not the
  // window, and the strip pushes every screen down by its own height: left out
  // of the offset, a form typed offline (an entry in the basement gym, the
  // server address) stopped that far short of the keyboard
  it('tells a keyboard form how far down the strip pushed it', () => {
    const os = jest.replaceProperty(Platform, 'OS', 'android');
    const form = () => (
      <SafeAreaProvider initialMetrics={SAFE_AREA}>
        <OfflineFrame>
          <Screen keyboard>
            <Text>Adım</Text>
          </Screen>
        </OfflineFrame>
      </SafeAreaProvider>
    );
    const offsetOf = (tree: ReactTestRenderer) => tree.root.findByType(KeyboardAvoidingView).props.keyboardVerticalOffset;
    try {
      mockConnection.online = false;
      let tree!: ReactTestRenderer;
      act(() => {
        tree = create(form());
      });
      const [strip] = stripOf(tree);
      act(() => strip!.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 62 } } }));
      expect(offsetOf(tree)).toBe(62);

      mockConnection.online = true;
      act(() => tree.update(form()));
      expect(offsetOf(tree)).toBe(0);
      act(() => tree.unmount());
    } finally {
      os.restore();
    }
  });
});

describe('the OS asking for less motion', () => {
  const listen = AccessibilityInfo.addEventListener as jest.Mock;

  function Probe({ seen }: { seen: boolean[] }) {
    seen.push(useReducedMotion());
    return null;
  }

  // switched on with the results open, the crown stops and the confetti goes
  it('follows the setting while on screen, and stops listening once gone', async () => {
    const remove = jest.fn();
    listen.mockImplementationOnce(() => ({ remove }));
    const seen: boolean[] = [];
    let tree!: ReactTestRenderer;
    await act(async () => {
      tree = create(<Probe seen={seen} />);
    });
    expect(seen[seen.length - 1]).toBe(false);
    const [event, changed] = listen.mock.calls[listen.mock.calls.length - 1] as [string, (on: boolean) => void];
    expect(event).toBe('reduceMotionChanged');

    act(() => changed(true));
    expect(seen[seen.length - 1]).toBe(true);
    act(() => changed(false));
    expect(seen[seen.length - 1]).toBe(false);

    act(() => tree.unmount());
    expect(remove).toHaveBeenCalledTimes(1);
  });
});

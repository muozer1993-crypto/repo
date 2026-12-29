
describe('VERIFIER PROBES: usage access help', () => {
  const { Platform } = require('react-native') as typeof import('react-native');
  let os: { restore: () => void } | null = null;
  let version: jest.SpyInstance | null = null;

  type AppStateListener = Parameters<(typeof import('react-native'))['AppState']['addEventListener']>[1];
  let appStateListeners: AppStateListener[] = [];
  let added = 0;
  const addEventListener = () =>
    (require('react-native') as typeof import('react-native')).AppState.addEventListener as unknown as jest.Mock;
  let preset: ((...args: unknown[]) => unknown) | undefined;

  function android(api: number): void {
    os = jest.replaceProperty(Platform, 'OS', 'android');
    version = jest.spyOn(Platform, 'Version', 'get').mockReturnValue(api);
  }

  beforeEach(() => {
    mockScreenTime.availability = { available: false, reason: 'permission' };
    mockDeviceHealth.openSettings.mockClear();
    appStateListeners = [];
    added = 0;
    preset = addEventListener().getMockImplementation();
    addEventListener().mockImplementation((_event: string, handler: AppStateListener) => {
      appStateListeners.push(handler);
      added += 1;
      return {
        remove: () => {
          appStateListeners = appStateListeners.filter((candidate) => candidate !== handler);
        },
      };
    });
  });

  afterEach(() => {
    if (preset) addEventListener().mockImplementation(preset);
    mockScreenTime.availability = null;
    version?.mockRestore();
    version = null;
    os?.restore();
    os = null;
  });

  async function away(): Promise<void> {
    await act(async () => {
      for (const listener of [...appStateListeners]) listener('background');
    });
    await settle();
  }

  async function comeBack(): Promise<void> {
    await act(async () => {
      for (const listener of [...appStateListeners]) listener('active');
    });
    await settle();
  }

  async function renderSettings(): Promise<ReactTestRenderer> {
    const SettingsScreen = require('@/app/(app)/settings').default;
    const tree = renderScreen(<SettingsScreen />);
    await settle();
    return tree;
  }

  async function renderChallenge(): Promise<ReactTestRenderer> {
    searchParams.id = 'c-1';
    const detail = challengeDetail();
    api.challenge = jest.fn(async () => ({
      ...detail,
      challenge: {
        ...detail.challenge,
        typeKey: 'ekran_suresi_beyani',
        metricType: 'manual_lower_is_better' as const,
        direction: 'lower' as const,
        unit: 'dk',
      },
    }));
    const ChallengeScreen = require('@/app/(app)/challenge/[id]/index').default;
    const tree = renderScreen(<ChallengeScreen />);
    await settle();
    return tree;
  }

  const SHEET_TITLE = 'Gri anahtar nasıl açılır?';

  it('V1 Ayarlar: the sheet survives every return and goes once access is given', async () => {
    android(35);
    const access = jest.spyOn(require('@/services/screenTime'), 'requestScreenTimePermission').mockResolvedValue(true);
    try {
      const tree = await renderSettings();
      const before = appStateListeners.length;
      press(tree, 'Nasıl açılır?');
      await settle();
      expect(rendered(tree)).toContain(SHEET_TITLE);

      press(tree, 'Anahtara git');
      await settle();
      await away();
      await comeBack();
      expect(rendered(tree)).toContain(SHEET_TITLE);
      expect(appStateListeners.length).toBe(before);

      press(tree, 'Bilgi sayfasına git');
      await settle();
      await away();
      await comeBack();
      expect(rendered(tree)).toContain(SHEET_TITLE);
      expect(appStateListeners.length).toBe(before);

      press(tree, 'Anahtarı aç');
      await settle();
      mockScreenTime.availability = { available: true, source: 'usage_stats' };
      await away();
      await comeBack();
      const text = rendered(tree);
      expect(text).not.toContain(SHEET_TITLE);
      expect(text).not.toContain('Kullanım erişimi ver'.toUpperCase());
      expect(() => findWith(tree, 'title', 'Nasıl açılır?', 'onPress')).toThrow();
      expect(() => findWith(tree, 'title', 'Kullanım erişimi ver', 'onPress')).toThrow();
      expect(text).toContain('Ekran süren telefondan okunuyor');
      expect(appStateListeners.length).toBe(before);
      console.log('V1 listeners before/after:', before, appStateListeners.length, 'added in total:', added);
    } finally {
      access.mockRestore();
    }
  });

  it('V2 çelınc: the sheet survives every return and goes once access is given', async () => {
    android(35);
    const screenTime = require('@/services/screenTime');
    const access = jest.spyOn(screenTime, 'requestScreenTimePermission').mockResolvedValue(true);
    const minutes = jest.spyOn(screenTime, 'getTodayScreenMinutes').mockResolvedValue(73);
    try {
      const tree = await renderChallenge();
      const before = appStateListeners.length;
      press(tree, 'Nasıl açılır?');
      await settle();
      expect(rendered(tree)).toContain(SHEET_TITLE);

      press(tree, 'Anahtara git');
      await settle();
      expect(access).toHaveBeenCalledTimes(1);
      await away();
      await comeBack();
      expect(rendered(tree)).toContain(SHEET_TITLE);

      press(tree, 'Bilgi sayfasına git');
      await settle();
      expect(mockDeviceHealth.openSettings).toHaveBeenCalledTimes(1);
      await away();
      await comeBack();
      expect(rendered(tree)).toContain(SHEET_TITLE);

      press(tree, 'Anahtarı aç');
      await settle();
      expect(access).toHaveBeenCalledTimes(2);
      mockScreenTime.availability = { available: true, source: 'usage_stats' };
      await away();
      await comeBack();
      const text = rendered(tree);
      expect(text).not.toContain(SHEET_TITLE);
      expect(() => findWith(tree, 'title', 'Nasıl açılır?', 'onPress')).toThrow();
      findWith(tree, 'title', 'Senkronla', 'onPress');
      expect(text).toContain('73');
      expect(appStateListeners.length).toBe(before);
    } finally {
      access.mockRestore();
      minutes.mockRestore();
    }
  });

  it('V3 the step buttons and the step card: colours', async () => {
    android(35);
    const tree = await renderSettings();
    press(tree, 'Nasıl açılır?');
    await settle();
    const { StyleSheet: SS } = require('react-native') as typeof import('react-native');
    const button = findWith(tree, 'title', 'Anahtara git', 'onPress');
    // the Pressable under the Button
    const [pressable] = button.findAll(
      (node) => typeof node.type !== 'string' && typeof node.props.style === 'function' && node.props.accessibilityRole === 'button'
    );
    const buttonStyle = SS.flatten(pressable.props.style({ pressed: false }));
    // the step card: nearest ancestor View with padding and a background
    let holder = button.parent;
    let cardStyle: Record<string, unknown> | undefined;
    while (holder) {
      const flat = SS.flatten(holder.props.style) as Record<string, unknown> | undefined;
      if (flat && flat.backgroundColor && flat.flexDirection === 'row') {
        cardStyle = flat;
        break;
      }
      holder = holder.parent;
    }
    const outer = findWith(tree, 'title', 'Nasıl açılır?', 'onPress');
    const [outerPressable] = outer.findAll(
      (node) => typeof node.type !== 'string' && typeof node.props.style === 'function' && node.props.accessibilityRole === 'button'
    );
    const outerStyle = SS.flatten(outerPressable.props.style({ pressed: false }));
    console.log(
      'V3 step button bg:', buttonStyle.backgroundColor, 'border:', buttonStyle.borderWidth, buttonStyle.borderColor,
      '| step card bg:', cardStyle?.backgroundColor, 'border:', cardStyle?.borderWidth,
      '| outer button bg:', outerStyle.backgroundColor,
      '| tokens surface/surfaceHigh/border:', Colors.surface, Colors.surfaceHigh, Colors.border
    );
    expect(buttonStyle.backgroundColor).toBe(cardStyle?.backgroundColor);
  });

  it('V4 a re-read that errors takes the block and the open sheet away', async () => {
    android(35);
    const access = jest.spyOn(require('@/services/screenTime'), 'requestScreenTimePermission').mockResolvedValue(true);
    try {
      const tree = await renderSettings();
      press(tree, 'Nasıl açılır?');
      await settle();
      press(tree, 'Anahtara git');
      await settle();
      mockScreenTime.availability = { available: false, reason: 'error', detail: 'x' };
      await away();
      await comeBack();
      console.log('V4 sheet after error re-read:', rendered(tree).includes(SHEET_TITLE));
    } finally {
      access.mockRestore();
    }
  });

  it('V5 the Modal stays visible across the round trip and closes on request (Android back)', async () => {
    android(35);
    const access = jest.spyOn(require('@/services/screenTime'), 'requestScreenTimePermission').mockResolvedValue(true);
    try {
      const tree = await renderSettings();
      const { Modal } = require('react-native') as typeof import('react-native');
      const sheetModal = () =>
        tree.root
          .findAllByType(Modal)
          .filter((node) => node.findAll((child) => child.props.children === SHEET_TITLE).length > 0 || node.props.visible)
          .map((node) => node.props.visible);
      press(tree, 'Nasıl açılır?');
      await settle();
      const visibleBefore = tree.root.findAllByType(Modal).filter((node) => node.props.visible === true).length;
      press(tree, 'Bilgi sayfasına git');
      await settle();
      await away();
      await comeBack();
      const visibleAfter = tree.root.findAllByType(Modal).filter((node) => node.props.visible === true).length;
      console.log('V5 visible modals before/after return:', visibleBefore, visibleAfter, sheetModal());
      expect(visibleBefore).toBe(1);
      expect(visibleAfter).toBe(1);
      const [open] = tree.root.findAllByType(Modal).filter((node) => node.props.visible === true);
      act(() => {
        open.props.onRequestClose();
      });
      await settle();
      expect(tree.root.findAllByType(Modal).filter((node) => node.props.visible === true).length).toBe(0);
      expect(rendered(tree)).toContain('Üç adımda açılıyor');
      findWith(tree, 'title', 'Nasıl açılır?', 'onPress');
    } finally {
      access.mockRestore();
    }
  });
});

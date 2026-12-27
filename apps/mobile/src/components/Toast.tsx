import { createContext, useCallback, useContext, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { AccessibilityInfo, Animated, Platform, Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Text } from '@/components/Text';
import { Colors, Layout, Radius, Shadow, Spacing } from '@/theme';
import { announce } from '@/utils/a11y';
import { USE_NATIVE_DRIVER, useAnimatedValue } from '@/utils/animation';

export type ToastKind = 'info' | 'success' | 'danger' | 'taunt';

export interface ToastOptions {
  title: string;
  body?: string;
  kind?: ToastKind;
  durationMs?: number;
  onPress?: () => void;
  /**
   * The phone shows the same notification as a banner: a push or a reminder
   * that came in while the app is open. VoiceOver and TalkBack read that out
   * and it stays in the phone's list, so the toast is neither read out again
   * nor kept up longer for a screen reader.
   */
  mirrorsBanner?: boolean;
}

interface ToastState extends ToastOptions {
  id: number;
  /** VoiceOver or TalkBack is on (show): under VoiceOver the toast then takes no touch (ToastView) */
  screenReader?: boolean;
  /** kept up at least a minute for the screen reader (show) */
  held?: boolean;
}

const ToastContext = createContext<(options: ToastOptions) => void>(() => {});

export function useToast(): (options: ToastOptions) => void {
  return useContext(ToastContext);
}

/** What a ToastView needs to draw the current toast, wherever it is mounted. */
interface ToastStateValue {
  toast: ToastState | null;
  opacity: Animated.Value;
  hide: () => void;
  /** the real status-bar inset, read above the offline strip's override (OfflineFrame) */
  topInset: number;
  /** where the routes begin: that inset, or the lower edge of what takes the top above them (useToastRoutesTop) */
  routesTop: number;
}

const ToastStateContext = createContext<ToastStateValue | null>(null);

const ToastRoutesTopContext = createContext<(top: number) => void>(() => {});

/**
 * Tells the toast where the routes begin while something above them takes the
 * top: the offline strip pushes every header down by its own height, and a
 * toast held for a screen reader, placed by the status bar alone, sat on the
 * back circle it is there to keep clear of. 0 while nothing takes it.
 */
export function useToastRoutesTop(top: number): void {
  const report = useContext(ToastRoutesTopContext);
  useEffect(() => {
    report(top);
    return () => report(0);
  }, [report, top]);
}

/**
 * The open Sheets, in the order they opened. A Sheet is an RN Modal: its own
 * window on Android and iOS and a body portal on the web, so a toast drawn in
 * the root tree sits under its scrim, dimmed and out of reach of a tap. The
 * Sheet opened last draws the toast instead, and the provider only while none
 * is open.
 */
interface ToastLayers {
  push: (id: string) => void;
  pop: (id: string) => void;
  top: string | null;
}

const ToastLayerContext = createContext<ToastLayers>({ push: () => {}, pop: () => {}, top: null });

/** Registers an open layer; true while it is the one that should draw the toast. */
export function useToastLayer(visible: boolean): boolean {
  const { push, pop, top } = useContext(ToastLayerContext);
  const id = useId();
  useEffect(() => {
    if (!visible) return;
    push(id);
    return () => pop(id);
  }, [visible, id, push, pop]);
  return visible && top === id;
}

const KIND_COLOR: Record<ToastKind, string> = {
  info: Colors.info,
  success: Colors.success,
  danger: Colors.danger,
  taunt: Colors.accent,
};

/**
 * How long a toast with an action stays up while VoiceOver or TalkBack is on.
 * Its words are read out as it comes up, but the tap has to reach it first,
 * and it is the last thing in the swipe order: gone after its 8 s, it took the
 * one way to the step permission's switch with it. Not for good, though:
 * TalkBack has no escape scrub, so only its own tap would put it away. It
 * waits below the header meanwhile (ToastView), clear of the back and close
 * circles.
 */
const SCREEN_READER_ACTION_MS = 60_000;

/** The toast now up, as the screen reader's coming and going needs it. */
interface Raised {
  id: number;
  /** how long it stays by itself */
  duration: number;
  /** it has an action and is no banner's double: a screen reader gets the minute for it */
  holdable: boolean;
  held: boolean;
}

/**
 * A screen reader is on as the toast comes up, or comes on or goes off with it
 * up. On: the toast is the reader's (ToastView), and one with an action gets
 * its minute from now. Off: it is anybody's again, on its own time from now.
 */
function followScreenReader(
  on: boolean,
  up: Raised,
  timer: { current: ReturnType<typeof setTimeout> | null },
  setToast: (update: (current: ToastState | null) => ToastState | null) => void,
  hide: () => void
): void {
  const { id, duration } = up;
  const held = on && up.holdable;
  setToast((current) => (current?.id === id ? { ...current, screenReader: on, held } : current));
  // only being held, or no longer, changes the time it has left
  if (held === up.held) return;
  up.held = held;
  if (timer.current) clearTimeout(timer.current);
  timer.current = setTimeout(hide, held ? Math.max(duration, SCREEN_READER_ACTION_MS) : duration);
}

/** In-app banner used for events that arrive while the app is open. */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [toast, setToast] = useState<ToastState | null>(null);
  const opacity = useAnimatedValue(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const insets = useSafeAreaInsets();
  const nextId = useRef(0);
  // which way the running fade goes, so it can be picked up again (below)
  const fading = useRef<'in' | 'out'>('in');
  // none once it is on its way out (hide)
  const raised = useRef<Raised | null>(null);
  const [routesTop, setRoutesTop] = useState(0);
  const [layers, setLayers] = useState<string[]>([]);
  // Made once: each open Sheet's effect depends on these, and a new pair per
  // render would pop and re-push every open Sheet, reshuffling which is on top.
  const [{ push, pop }] = useState(() => ({
    push: (id: string) => setLayers((open) => [...open.filter((other) => other !== id), id]),
    pop: (id: string) => setLayers((open) => open.filter((other) => other !== id)),
  }));

  const hide = useCallback(() => {
    raised.current = null;
    fading.current = 'out';
    Animated.timing(opacity, { toValue: 0, duration: 180, useNativeDriver: USE_NATIVE_DRIVER }).start(
      ({ finished }) => {
        // `show` interrupts this fade with `opacity.setValue(0)`, which fires
        // this callback with finished=false; clearing then would wipe the toast
        // that was just raised
        if (finished) setToast(null);
      }
    );
  }, [opacity]);

  const show = useCallback(
    (options: ToastOptions) => {
      nextId.current += 1;
      const id = nextId.current;
      setToast({ ...options, id });
      fading.current = 'in';
      opacity.setValue(0);
      Animated.timing(opacity, { toValue: 1, duration: 180, useNativeDriver: USE_NATIVE_DRIVER }).start();
      if (timer.current) clearTimeout(timer.current);
      const duration = options.durationMs ?? 4200;
      timer.current = setTimeout(hide, duration);
      raised.current = { id, duration, holdable: !!options.onPress && !options.mirrorsBanner, held: false };
      // A screen reader does not notice a view that appears where its focus
      // is not: "Yazıldı" or "Sıraya alındı" after "Kaydet" went unheard. The
      // phone reads its own banner out, and keeps the notification in its list.
      if (!options.mirrorsBanner) announce(options.body ? `${options.title}. ${options.body}` : options.title);
      // react-native-web answers that a screen reader is always on
      if (Platform.OS === 'web') return;
      void AccessibilityInfo.isScreenReaderEnabled().then(
        (on) => {
          const up = raised.current;
          // a newer toast keeps its own time, and one on its way out goes
          if (on && up?.id === id) followScreenReader(true, up, timer, setToast, hide);
        },
        () => {}
      );
    },
    [hide, opacity]
  );

  const value = useMemo(() => show, [show]);

  // A toast raised just before the provider goes away (a screen test tearing
  // down) must not fire its hide into an unmounted tree.
  useEffect(() => {
    const pending = timer;
    return () => {
      if (pending.current) clearTimeout(pending.current);
    };
  }, []);

  // Switched off with a toast up (a friend who sees takes the phone over): it
  // took no touch and had its minute for a reader that is gone, and a tap on
  // it went to whatever lay under it. It takes its touch again, back in its
  // place and on its own time. Switched on with one up (or back on, a slip
  // undone): the toast lay over "Geri" taking touches again, the very thing
  // it must not do under VoiceOver. It is treated as one that came up with
  // the reader on.
  useEffect(() => {
    if (Platform.OS === 'web') return;
    const subscription = AccessibilityInfo.addEventListener('screenReaderChanged', (on) => {
      const up = raised.current;
      if (up) followScreenReader(on, up, timer, setToast, hide);
    });
    return () => subscription.remove();
  }, [hide]);

  const top = layers[layers.length - 1] ?? null;
  const showing = toast !== null;

  // The toast changes views when a Sheet opens or closes over it, and Animated
  // stops a running fade once the last view on its value goes away: a fade-in
  // froze where it was (often still invisible), a fade-out never cleared the
  // toast. Whichever view draws it now finishes the fade.
  useEffect(() => {
    if (!showing) return;
    if (fading.current === 'out') hide();
    else Animated.timing(opacity, { toValue: 1, duration: 180, useNativeDriver: USE_NATIVE_DRIVER }).start();
  }, [top, showing, hide, opacity]);

  return (
    <ToastContext.Provider value={value}>
      <ToastStateContext.Provider
        value={{ toast, opacity, hide, topInset: insets.top, routesTop: Math.max(insets.top, routesTop) }}>
        <ToastRoutesTopContext.Provider value={setRoutesTop}>
          <ToastLayerContext.Provider value={{ push, pop, top }}>
            {children}
            {layers.length === 0 ? <ToastView /> : null}
          </ToastLayerContext.Provider>
        </ToastRoutesTopContext.Provider>
      </ToastStateContext.Provider>
    </ToastContext.Provider>
  );
}

/**
 * The toast itself. ToastProvider draws it over the app while no Sheet is
 * open; the topmost open Sheet draws it inside its Modal (useToastLayer).
 */
export function ToastView() {
  const state = useContext(ToastStateContext);
  if (!state?.toast) return null;
  const { toast, opacity, hide, topInset, routesTop } = state;
  const activate = () => {
    toast.onPress?.();
    hide();
  };
  return (
    <Animated.View
      // VoiceOver answers a double-tap by tapping the middle of what it has
      // in focus, and the toast on top took that tap: "Geri" under it opened
      // the phone's settings. With VoiceOver on it takes no touch, and its
      // own double-tap and escape scrub reach it without one (below). Not
      // under TalkBack: that presses the view in focus through the view's own
      // click, with no touch for a toast to take, and finds what is under a
      // finger by a hover that a view taking no touch is never asked about,
      // so the toast could only be swiped to.
      pointerEvents={toast.screenReader && Platform.OS === 'ios' ? 'none' : 'box-none'}
      // held a minute, it waits below the header's band instead of on it
      style={[styles.wrap, { top: (toast.held ? routesTop + Layout.headerHeight : topInset) + Spacing.sm, opacity }]}>
      <Pressable
        accessibilityRole="button"
        onPress={activate}
        onAccessibilityTap={activate}
        onAccessibilityEscape={hide}
        style={[styles.toast, { borderColor: KIND_COLOR[toast.kind ?? 'info'] }]}>
        <View style={[styles.stripe, { backgroundColor: KIND_COLOR[toast.kind ?? 'info'] }]} />
        <View style={styles.body}>
          <Text variant="small" bold numberOfLines={1}>
            {toast.title}
          </Text>
          {/* Never cut: two lines dropped the end of the Health Connect
              refusal (and why a phone may have no "Ek erişim"), and at a
              larger font the advice in shorter ones. */}
          {toast.body ? (
            <Text variant="tiny" muted>
              {toast.body}
            </Text>
          ) : null}
        </View>
      </Pressable>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  wrap: { position: 'absolute', left: 0, right: 0, alignItems: 'center', paddingHorizontal: Spacing.lg, zIndex: 100 },
  toast: {
    flexDirection: 'row',
    alignItems: 'stretch',
    backgroundColor: Colors.surfaceHigh,
    borderRadius: Radius.md,
    borderWidth: 1,
    overflow: 'hidden',
    width: '100%',
    maxWidth: Layout.maxWidth,
    ...Shadow.card,
  },
  stripe: { width: 4 },
  body: { flex: 1, paddingVertical: Spacing.md, paddingHorizontal: Spacing.md, gap: 2 },
});

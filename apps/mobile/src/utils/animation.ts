import { useEffect, useState } from 'react';
import { AccessibilityInfo, Animated, Platform } from 'react-native';

/**
 * `useNativeDriver` on web logs "Animated: `useNativeDriver` is not supported
 * because the native animated module is missing" and silently falls back to the
 * JS driver, so every `Animated` call in the app passes this instead of `true`.
 */
export const USE_NATIVE_DRIVER = Platform.OS !== 'web';

/**
 * A stable `Animated.Value` that satisfies the React Compiler.
 *
 * The usual `useRef(new Animated.Value(0)).current` reads a ref during render,
 * which the compiler rejects (and which would break if it ever re-ordered the
 * read). `useState` with a lazy initialiser gives the same "created once" value
 * without touching a ref.
 */
export function useAnimatedValue(initial = 0): Animated.Value {
  const [value] = useState(() => new Animated.Value(initial));
  return value;
}

/** The OS's "reduce motion" as last read, so a screen opened later starts from it. */
let reduceMotion = false;

/**
 * Reads the OS setting into that cache. The root layout calls it at start-up:
 * the answer comes asynchronously, and a winner's results screen opened
 * before it came would spring and burst first and only then keep still.
 */
export async function primeReducedMotion(): Promise<void> {
  try {
    reduceMotion = await AccessibilityInfo.isReduceMotionEnabled();
  } catch {
    // no answer: the motion stays
  }
}

/**
 * Whether the OS asks for less motion (iOS "Hareketi Azalt", Android
 * "Animasyonları kaldır", a browser's prefers-reduced-motion). RN's Animated
 * does not follow it by itself, so what moves only for show checks this and
 * keeps still instead.
 */
export function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(reduceMotion);
  useEffect(() => {
    let live = true;
    const apply = (on: boolean) => {
      reduceMotion = on;
      if (live) setReduced(on);
    };
    // asked again: it may have changed while nothing here listened
    void AccessibilityInfo.isReduceMotionEnabled().then(apply, () => {});
    const subscription = AccessibilityInfo.addEventListener('reduceMotionChanged', apply);
    return () => {
      live = false;
      subscription.remove();
    };
  }, []);
  return reduced;
}

import { AccessibilityInfo, Platform } from 'react-native';

/**
 * Has VoiceOver or TalkBack read `text` out, after whatever it is saying now:
 * for words that appear where its focus is not, a toast, or a form's error
 * while the focus stays on the button that was pressed. Queued, because a tap
 * that also changes the screen (the entry form closing on "Kaydet") starts a
 * readout of its own, which cuts an announcement made without it short.
 *
 * Nothing on the web: react-native-web has no
 * announceForAccessibilityWithOptions, so the call would throw out of the
 * toast() or the submit that made it.
 */
export function announce(text: string): void {
  if (Platform.OS === 'web') return;
  AccessibilityInfo.announceForAccessibilityWithOptions(text, { queue: true });
}

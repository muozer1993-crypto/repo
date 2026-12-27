import { LIMITS, getChallengeType, t } from '@koydum/shared';
import * as Haptics from 'expo-haptics';
import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { usePreventRemove } from 'expo-router/react-navigation';
import { useEffect, useRef, useState } from 'react';
import { Animated, BackHandler, Platform, StyleSheet, View } from 'react-native';

import { Button } from '@/components/Button';
import { Card } from '@/components/Card';
import { EmptyState } from '@/components/EmptyState';
import { Loading } from '@/components/Loading';
import { ProgressBar } from '@/components/ProgressBar';
import { Screen } from '@/components/Screen';
import { SegmentedControl } from '@/components/SegmentedControl';
import { Sheet } from '@/components/Sheet';
import { Text } from '@/components/Text';
import { useAddEntry, useChallenge } from '@/hooks/queries';
import {
  FOCUS_PRESETS,
  GRACE_MS,
  abandon,
  createSession,
  finishEarly,
  focusMinutesLeft,
  loadSession,
  onBackground,
  onForeground,
  saveSession,
  snapshot,
  tick,
  watchAppState,
  type FocusSession,
} from '@/services/focus';
import { useChallengeTimezone } from '@/hooks/useTimezone';
import { USE_NATIVE_DRIVER, useAnimatedValue } from '@/utils/animation';
import { stillSignedInAs, useAuth, useLevel } from '@/store/auth';
import { Colors, Radius, Spacing } from '@/theme';
import { safeDayKey, safeTodayKey } from '@/utils/datetime';
import { errorText } from '@/utils/errors';
import { formatClock, formatMinutes } from '@/utils/format';
import { uuidV4 } from '@/utils/ids';
import { runningUnseen } from '@/utils/joinWindow';
import { useClockSkew } from '@/utils/serverClock';

const KEEP_AWAKE_TAG = 'koydum-focus';
/**
 * A session stops this long before the çelınc ends, so its minutes still reach
 * the server (which refuses a focus entry from `endsAt` on) over a slow network.
 */
const END_MARGIN_MS = 30_000;

/** A session the server did not answer for: parked in the offline queue, not on the score yet. */
function parkedLine(minutes: number): string {
  return `${formatMinutes(minutes)} telefonda bekliyor, bağlantı gelince skoruna eklenecek.`;
}


export default function FocusScreen() {
  const params = useLocalSearchParams<{ id: string }>();
  const id = typeof params.id === 'string' ? params.id : '';
  const level = useLevel();

  const query = useChallenge(id);
  const detail = query.data;
  // the day a session is written to: the çelınc's, not wherever the phone is now
  const tz = useChallengeTimezone(detail);
  const type = detail ? getChallengeType(detail.challenge.typeKey) : undefined;
  // an end that cannot be read caps nothing, rather than every session at NaN
  const parsedEnd = detail ? Date.parse(detail.challenge.endsAt) : NaN;
  // The server ends the çelınc on its own clock (it refuses a focus entry from
  // `endsAt` on), so a server ahead of this phone ends it that much sooner on
  // the phone's clock. Never later: the session is dated by the phone's day,
  // and an end pushed past the phone's midnight would post a day the çelınc
  // does not have.
  const skew = useClockSkew() ?? 0;
  const endsAtMs = Number.isNaN(parsedEnd) ? Infinity : parsedEnd - Math.max(0, skew);
  const addEntry = useAddEntry(id);

  const [restored, setRestored] = useState(false);
  const [session, setSession] = useState<FocusSession | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [preset, setPreset] = useState<number>(FOCUS_PRESETS[1]);
  const [confirmQuit, setConfirmQuit] = useState(false);
  const [savedMinutes, setSavedMinutes] = useState<number | null>(null);
  // minutes the offline queue holds under the session's id; they go out by themselves
  const [queuedMinutes, setQueuedMinutes] = useState<number | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const postedRef = useRef<string | null>(null);
  const celebrate = useAnimatedValue(0);
  // what today still takes of the catalog's 360 a day (Infinity until the çelınc loads)
  const dayLeft =
    detail && type ? focusMinutesLeft(detail.myEntries, safeTodayKey(tz, new Date(now)), type.maxPerDay) : Infinity;

  /* ------------------------------------------------------------ restore */
  useEffect(() => {
    let alive = true;
    void loadSession(Date.now()).then((stored) => {
      if (!alive) return;
      // A session another account left here (the phone changed hands, both
      // play this çelınc) is not this one's: restored, a finished one went up
      // again as this account's minutes and a burnt one offered to save them.
      // One that names no account is an older app's: nothing tells whether the
      // account signed in now started it or the one that signed out before it,
      // so it is nobody's. The account is read here, not as a dependency:
      // running this again mid-session would turn the live session into a burnt one.
      const owner = useAuth.getState().me?.id;
      if (stored && stored.challengeId === id && stored.ownerId !== undefined && stored.ownerId === owner) {
        setSession(stored);
      }
      setRestored(true);
    });
    return () => {
      alive = false;
    };
  }, [id]);

  /* --------------------------------------------------------- persistence */
  useEffect(() => {
    if (!restored || !session) return;
    void saveSession(session);
  }, [restored, session]);

  // On the web the screen can go without a question: the browser's back
  // button swaps the route out under the navigator (no beforeRemove), and a
  // reload or a closed tab ends the page before the AppState change commits.
  // The effect above never runs again, and storage keeps the start record,
  // which loadSession burns with nothing earned. A session still running is
  // stored as left at that moment instead, as going to the background does:
  // back within the grace window it goes on, later it is burnt with its whole
  // minutes to save.
  const sessionRef = useRef<FocusSession | null>(null);
  useEffect(() => {
    sessionRef.current = session;
  }, [session]);
  useEffect(() => {
    const keepAsLeft = () => {
      const current = sessionRef.current;
      // burnt by quit(), let go by leave() or reset(), or the account signed out
      if (current?.status !== 'running' || !stillSignedInAs(current.ownerId)) return;
      void saveSession(onBackground(current, Date.now()));
    };
    const page =
      Platform.OS === 'web' && typeof window !== 'undefined' && typeof window.addEventListener === 'function'
        ? window
        : null;
    page?.addEventListener('pagehide', keepAsLeft);
    return () => {
      page?.removeEventListener('pagehide', keepAsLeft);
      keepAsLeft();
    };
  }, []);

  /* --------------------------------------------------------------- tick */
  const live = session?.status === 'running' || session?.status === 'paused';
  useEffect(() => {
    if (!live) return;
    const timer = setInterval(() => {
      const stamp = Date.now();
      setNow(stamp);
      setSession((prev) => {
        if (!prev) return prev;
        const next = tick(prev, stamp);
        // start() fits the session before the end, but pauses stretch it: stop
        // in time for the minutes to post through the 'done' effect below
        return stamp >= endsAtMs - END_MARGIN_MS ? finishEarly(next, stamp) : next;
      });
    }, 1000);
    return () => clearInterval(timer);
  }, [live, endsAtMs]);

  // Nothing else moves `now` on the picker, and its "en fazla" line counts
  // down to the çelınc's end.
  useEffect(() => {
    if (live) return;
    const timer = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(timer);
  }, [live]);

  /* ----------------------------------------------------------- appstate */
  useEffect(() => {
    const unsubscribe = watchAppState((state) => {
      const stamp = Date.now();
      setNow(stamp);
      setSession((prev) => {
        if (!prev) return prev;
        return state === 'active' ? onForeground(prev, stamp) : onBackground(prev, stamp);
      });
    });
    return unsubscribe;
  }, []);

  /* --------------------------------------------------------- keep awake */
  const running = session?.status === 'running';
  useEffect(() => {
    if (!running) return;
    void activateKeepAwakeAsync(KEEP_AWAKE_TAG).catch(() => {});
    return () => {
      void deactivateKeepAwake(KEEP_AWAKE_TAG).catch(() => {});
    };
  }, [running]);

  /* -------------------------------------------------------- back button */
  // The on-screen "Vazgeç" asks first, but Android's back button just
  // unmounted the screen with the session still 'running' in storage, and the
  // next loadSession turns that into 'abandoned': a 45-minute session gone
  // without a question. While the timer is on screen every way out opens the
  // same "Seansı bitirelim mi?" sheet instead. quit() makes the session
  // 'abandoned', so leave() goes through afterwards. The gates below (no
  // çelınc loaded, a non-focus one) have no sheet to open, so they are not held.
  const timerShown = live && !!detail && type?.metricType === 'focus_minutes';
  useFocusEffect(() => {
    if (!timerShown) return;
    // also covers a timer with no screen under it, where back would put the
    // app in the background and burn the session ten seconds later
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      setConfirmQuit(true);
      return true;
    });
    return () => sub.remove();
  });
  // anything else that would pop the screen (an iOS swipe, a navigation from a
  // notification) takes the same path
  usePreventRemove(timerShown, () => setConfirmQuit(true));

  /* ------------------------------------------------------- post on done */
  // Declared before the effect that calls it: the React Compiler rejects
  // reading a binding that is still in its temporal dead zone.
  const submit = async (target: FocusSession) => {
    const earned = snapshot(target, Date.now()).earnedMinutes;
    if (earned < LIMITS.FOCUS_MIN_MINUTES) {
      setSaveError('Bir tam dakika bile dolmadı, kaydedecek bir şey yok.');
      return;
    }
    setSaving(true);
    setSaveError(null);
    setQueuedMinutes(null);
    try {
      const value = Math.min(earned, LIMITS.FOCUS_MAX_MINUTES);
      const result = await addEntry.mutateAsync({
        dayKey: safeTodayKey(tz),
        value,
        source: 'focus',
        sessionId: target.sessionId,
        clientTime: new Date().toISOString(),
      });
      // No answer, so the session was parked: a green "skoruna eklendi" claimed
      // minutes the server had not seen yet (and refuses once the çelınc is over)
      if (result.queued) {
        setQueuedMinutes(value);
        return;
      }
      // the server cuts a session to what is left of the day's cap: say what it kept
      setSavedMinutes(result.entry ? result.entry.value : earned);
    } catch (error) {
      setSaveError(errorText(error, 'Dakikalar sunucuya gitmedi.'));
    } finally {
      setSaving(false);
    }
  };

  /* ------------------------------------------------------- post on done */
  const status = session?.status;
  useEffect(() => {
    if (status !== 'done' || !session) return;
    if (postedRef.current === session.sessionId) return;
    postedRef.current = session.sessionId;
    if (Platform.OS !== 'web') {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    }
    Animated.sequence([
      Animated.timing(celebrate, { toValue: 1, duration: 320, useNativeDriver: USE_NATIVE_DRIVER }),
      Animated.timing(celebrate, { toValue: 0.85, duration: 220, useNativeDriver: USE_NATIVE_DRIVER }),
    ]).start();
    void submit(session);
    // `submit` closes over fresh state on every render; the guard above makes it run once
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status]);


  const start = () => {
    const stamp = Date.now();
    // 45 minutes at 23:30 on the last night would all be refused at midnight:
    // the session only runs for the time the çelınc has left, and for what the
    // day's cap has left
    const target = Math.min(preset, Math.floor((endsAtMs - stamp - END_MARGIN_MS) / 60_000), dayLeft);
    setNow(stamp);
    // the picker was a little behind; it now shows why nothing starts
    if (target < LIMITS.FOCUS_MIN_MINUTES) return;
    postedRef.current = null;
    setSavedMinutes(null);
    setQueuedMinutes(null);
    setSaveError(null);
    setSession(createSession(id, target, uuidV4(), stamp, useAuth.getState().me?.id));
    if (Platform.OS !== 'web') {
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy);
    }
  };

  const quit = () => {
    setConfirmQuit(false);
    const stamp = Date.now();
    setNow(stamp);
    setSession((prev) => (prev ? abandon(prev, stamp) : prev));
  };

  const reset = () => {
    sessionRef.current = null;
    postedRef.current = null;
    setSavedMinutes(null);
    setQueuedMinutes(null);
    setSaveError(null);
    setSession(null);
    void saveSession(null);
  };

  const leave = () => {
    sessionRef.current = null;
    void saveSession(null);
    if (router.canGoBack()) router.back();
    else router.replace({ pathname: '/challenge/[id]', params: { id } });
  };

  /* --------------------------------------------------------------- gate */

  // a link without an id leaves the query disabled, so the spinner would never end
  if (!id) {
    return (
      <Screen scroll contentStyle={styles.center}>
        <EmptyState
          emoji="🫥"
          title="Seans açılmadı"
          subtitle="Bu bağlantıda çelınc numarası yok. Odak seansını çelıncın içinden başlat."
          actionLabel="Geri dön"
          onAction={leave}
        />
      </Screen>
    );
  }

  if (query.isPending || !restored) {
    return (
      <Screen contentStyle={styles.center}>
        <Loading label="Seans hazırlanıyor..." />
      </Screen>
    );
  }

  // Only when nothing was ever loaded: the 45 s refetch failing mid-session
  // (a tunnel blip, airplane mode for focus) used to swap the running timer for
  // this screen, where back and "Geri dön" dropped the session without a word.
  if (!detail || !type) {
    return (
      <Screen scroll contentStyle={styles.center}>
        <EmptyState
          emoji="🫥"
          title="Seans açılmadı"
          subtitle={!detail ? errorText(query.error, 'Çelınc bilgisi gelmedi.') : 'Çelınc tipi tanınmadı.'}
          actionLabel="Geri dön"
          onAction={leave}
        />
      </Screen>
    );
  }

  if (type.metricType !== 'focus_minutes') {
    return (
      <Screen scroll contentStyle={styles.center}>
        <EmptyState
          emoji="🎯"
          title="Burada odak seansı yok"
          subtitle="Bu çelınc odak dakikasıyla ölçülmüyor. Seans sadece odak çelınclarında çalışır."
          actionLabel="Çelınca dön"
          onAction={leave}
        />
      </Screen>
    );
  }

  const snap = session ? snapshot(session, now) : null;
  // whole minutes a session started now may run (Infinity when the end is unknown)
  const minutesLeft = Math.floor((endsAtMs - now - END_MARGIN_MS) / 60_000);
  const tooLate = minutesLeft < LIMITS.FOCUS_MIN_MINUTES;
  const capped = dayLeft < LIMITS.FOCUS_MIN_MINUTES;
  // two yeses past the start: running, the server just has not said so yet
  const notActive =
    detail.challenge.status !== 'active' &&
    !runningUnseen(detail.challenge, detail.participants.filter((p) => p.status === 'accepted').length, now);
  const blocked = notActive || detail.me?.status !== 'accepted' || tooLate || capped;
  // on the çelınc's last day "Yarın devam" would promise a day it does not have
  const lastDay = safeDayKey(detail.challenge.endsAt, tz);
  const goesOn = lastDay === null || lastDay > safeTodayKey(tz, new Date(now));

  /* ------------------------------------------------------------- picker */

  if (!session || session.status === 'idle') {
    return (
      <Screen scroll safeBottom contentStyle={styles.content}>
        <View style={styles.pickerHead}>
          <Text style={styles.bigEmoji}>🎯</Text>
          <Text variant="big" center>
            Odak Seansı
          </Text>
          <Text variant="small" muted center>
            {t('focus_start', level)}
          </Text>
        </View>

        <Card>
          <Text variant="label" style={styles.label}>
            Süre
          </Text>
          <SegmentedControl
            options={FOCUS_PRESETS.map((minutes) => ({ value: minutes, label: `${minutes} dk` }))}
            value={preset}
            onChange={setPreset}
          />
          {/* when the çelınc's end cuts the session shorter still, the card below says so */}
          {capped ? null : (
            <Text variant="small" muted style={styles.hint}>
              {dayLeft < preset && dayLeft <= minutesLeft
                ? `Bugün ${dayLeft} dk hakkın kaldı, seans ${dayLeft} dk sürer.`
                : `Bugün ${dayLeft} dk hakkın kaldı.`}
            </Text>
          )}
          <Text variant="tiny" faint style={styles.hint}>
            Uygulamadan {Math.round(GRACE_MS / 1000)} saniyeden uzun çıkarsan seans yanar. Bildirime bakmak bile
            yeter.
          </Text>
        </Card>

        {blocked ? (
          <Card edgeColor={Colors.danger}>
            <Text variant="small">
              {notActive
                ? 'Çelınc aktif değil, seans süresi skora yazılmaz.'
                : detail.me?.status !== 'accepted'
                  ? 'Bu çelıncta oyuncu değilsin. Önce daveti kabul et.'
                  : now >= endsAtMs
                    ? 'Çelıncın süresi doldu, seans skora yazılmaz.'
                    : tooLate
                      ? 'Çelıncın bitmesine bir dakika bile yok, seans skora yazılmaz.'
                      : `Bugünlük ${type.maxPerDay} dk doldu.${goesOn ? ' Yarın devam.' : ''}`}
            </Text>
          </Card>
        ) : minutesLeft < FOCUS_PRESETS[FOCUS_PRESETS.length - 1] ? (
          <Card edgeColor={Colors.yellow}>
            <Text variant="small">
              Çelıncın bitmesine az kaldı, seans en fazla {formatMinutes(minutesLeft)} sayılır.
            </Text>
          </Card>
        ) : null}

        <Button
          title="Başlat"
          icon="▶️"
          size="xl"
          fullWidth
          disabled={blocked}
          onPress={start}
        />
        <Button title="Vazgeç" variant="ghost" size="md" fullWidth onPress={leave} />
      </Screen>
    );
  }

  /* ---------------------------------------------------------- finished */

  if (session.status === 'done') {
    return (
      <Screen scroll safeBottom contentStyle={styles.content}>
        <Animated.View
          style={[
            styles.pickerHead,
            { transform: [{ scale: celebrate.interpolate({ inputRange: [0, 1], outputRange: [0.9, 1.12] }) }] },
          ]}>
          <Text style={styles.bigEmoji}>🎉</Text>
          <Text variant="huge" center color={Colors.success}>
            {formatMinutes(session.targetMinutes)}
          </Text>
          <Text variant="lead" center>
            {t('focus_done', level)}
          </Text>
        </Animated.View>

        <Card edgeColor={savedMinutes !== null ? Colors.success : Colors.yellow}>
          {saving ? (
            <Loading label="Dakikalar yazılıyor..." />
          ) : queuedMinutes !== null ? (
            <Text variant="small" color={Colors.yellow}>
              {parkedLine(queuedMinutes)}
            </Text>
          ) : savedMinutes !== null ? (
            <Text variant="small">
              {savedMinutes < session.targetMinutes
                ? `${formatMinutes(savedMinutes)} skoruna eklendi. Günde en fazla ${type.maxPerDay} dk sayılıyor, fazlası yazılmadı.`
                : `${formatMinutes(savedMinutes)} skoruna eklendi.`}
            </Text>
          ) : (
            <View style={styles.retryBlock}>
              <Text variant="small" color={Colors.danger}>
                {saveError ?? 'Dakikalar henüz kaydedilmedi.'}
              </Text>
              <Button
                title="Tekrar dene"
                variant="secondary"
                size="md"
                onPress={() => void submit(session)}
              />
            </View>
          )}
        </Card>

        <Button title="Bitir" size="xl" fullWidth onPress={leave} />
        <Button
          title="Bir tur daha"
          variant="ghost"
          size="md"
          fullWidth
          onPress={reset}
        />
      </Screen>
    );
  }

  /* --------------------------------------------------------- abandoned */

  if (session.status === 'abandoned') {
    const earned = snap?.earnedMinutes ?? 0;
    return (
      <Screen scroll safeBottom contentStyle={styles.content}>
        <View style={styles.pickerHead}>
          <Text style={styles.bigEmoji}>💀</Text>
          <Text variant="big" center color={Colors.danger}>
            Seans yandı
          </Text>
          <Text variant="small" muted center>
            {t('focus_abandoned', level)}
          </Text>
        </View>

        <Card>
          <Text variant="small" muted>
            Biriken süre
          </Text>
          <Text variant="huge">{formatMinutes(earned)}</Text>
          {earned >= LIMITS.FOCUS_MIN_MINUTES ? (
            // parked under its sessionId: another "kaydet" would only park it again
            queuedMinutes !== null ? (
              <Text variant="small" color={Colors.yellow} style={styles.hint}>
                {parkedLine(queuedMinutes)}
              </Text>
            ) : savedMinutes !== null ? (
              <Text variant="small" color={Colors.success} style={styles.hint}>
                {formatMinutes(savedMinutes)} yine de skoruna yazıldı.
              </Text>
            ) : (
              <View style={styles.retryBlock}>
                <Text variant="tiny" faint>
                  Tam dakikalar hâlâ sayılabilir. Kaydedelim mi?
                </Text>
                {saveError ? (
                  <Text variant="tiny" color={Colors.danger}>
                    {saveError}
                  </Text>
                ) : null}
                <Button
                  title={`${formatMinutes(earned)} kaydet`}
                  variant="secondary"
                  size="md"
                  loading={saving}
                  onPress={() => void submit(session)}
                />
              </View>
            )
          ) : (
            <Text variant="tiny" faint style={styles.hint}>
              Bir tam dakika bile dolmadı, yazacak bir şey yok.
            </Text>
          )}
        </Card>

        <Button title="Yeniden başlat" size="lg" fullWidth onPress={reset} />
        <Button title="Çelınca dön" variant="ghost" size="md" fullWidth onPress={leave} />
      </Screen>
    );
  }

  /* ------------------------------------------------------------- timer */

  const paused = session.status === 'paused';
  const graceLeft = paused && session.leftAt != null ? Math.max(0, GRACE_MS - (now - session.leftAt)) : 0;

  // Scrolls so that "Vazgeç" can still be reached on a short phone or with a
  // large font, where the paused card pushed it under the navigation bar. Its
  // own key, so the dial does not open at wherever the picker was scrolled to.
  return (
    <Screen key="timer" scroll safeBottom contentStyle={styles.timerContent}>
      <View style={styles.timerTop}>
        <Text variant="label">{detail.challenge.title || type.nameTr}</Text>
        <Text variant="tiny" faint>
          Hedef {formatMinutes(session.targetMinutes)}
        </Text>
      </View>

      <View style={[styles.dial, paused && styles.dialPaused]}>
        <Text variant="giant" style={styles.clock}>
          {formatClock(Math.ceil((snap?.remainingMs ?? 0) / 1000))}
        </Text>
        <Text variant="tiny" faint>
          {formatMinutes(snap?.earnedMinutes ?? 0)} biriktirdin
        </Text>
      </View>

      <View style={styles.progressWrap}>
        <ProgressBar value={snap?.progress ?? 0} color={paused ? Colors.danger : Colors.accent} height={10} />
        <Text variant="tiny" faint center>
          %{Math.round((snap?.progress ?? 0) * 100)}
        </Text>
      </View>

      {paused ? (
        <Card edgeColor={Colors.danger}>
          <Text variant="lead" center color={Colors.danger}>
            Geri dön!
          </Text>
          <Text variant="small" center muted>
            {Math.ceil(graceLeft / 1000)} saniye içinde uygulamaya dönmezsen seans yanacak.
          </Text>
        </Card>
      ) : (
        <Text variant="lead" center muted style={styles.handsOff}>
          Elini telefondan çek. Ekran açık kalsın.
        </Text>
      )}

      <Button title="Vazgeç" variant="ghost" size="md" fullWidth onPress={() => setConfirmQuit(true)} />

      <Sheet visible={confirmQuit} onClose={() => setConfirmQuit(false)} title="Seansı bitirelim mi?">
        <Text variant="small" muted>
          Şu ana kadar {formatMinutes(snap?.earnedMinutes ?? 0)} biriktirdin. Vazgeçersen sadece tam dakikaları
          kaydedebilirsin.
        </Text>
        <Button title="Evet, vazgeçtim" variant="danger" fullWidth onPress={quit} />
        <Button title="Devam ediyorum" variant="secondary" fullWidth onPress={() => setConfirmQuit(false)} />
      </Sheet>
    </Screen>
  );
}

const styles = StyleSheet.create({
  content: { gap: Spacing.lg, paddingVertical: Spacing.xl, justifyContent: 'center' },
  center: { justifyContent: 'center' },
  pickerHead: { alignItems: 'center', gap: Spacing.sm },
  bigEmoji: { fontSize: 56 },
  label: { marginBottom: Spacing.sm },
  hint: { marginTop: Spacing.sm },
  retryBlock: { gap: Spacing.sm, marginTop: Spacing.sm },

  timerContent: { gap: Spacing.xl, justifyContent: 'center', paddingVertical: Spacing.xl },
  timerTop: { alignItems: 'center', gap: 2 },
  dial: {
    alignSelf: 'center',
    width: 260,
    height: 260,
    borderRadius: Radius.pill,
    borderWidth: 4,
    borderColor: Colors.accent,
    backgroundColor: Colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.xs,
  },
  dialPaused: { borderColor: Colors.danger },
  clock: { letterSpacing: -2 },
  progressWrap: { gap: Spacing.sm },
  handsOff: { paddingHorizontal: Spacing.lg },
});

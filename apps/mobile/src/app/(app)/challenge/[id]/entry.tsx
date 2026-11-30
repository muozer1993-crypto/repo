import type { ChallengeType } from '@koydum/shared';
import { LIMITS, addDays, diffDayKeys, getChallengeType, t } from '@koydum/shared';
import { Image } from 'expo-image';
import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { Platform, StyleSheet, View } from 'react-native';

import { Button } from '@/components/Button';
import { Card } from '@/components/Card';
import { Chip } from '@/components/Chip';
import { EmptyState } from '@/components/EmptyState';
import { Input } from '@/components/Input';
import { Loading } from '@/components/Loading';
import { Screen } from '@/components/Screen';
import { SegmentedControl } from '@/components/SegmentedControl';
import { Text } from '@/components/Text';
import { useToast } from '@/components/Toast';
import { useAddEntry, useChallenge } from '@/hooks/queries';
import { useProofPhoto } from '@/hooks/useProofPhoto';
import { useChallengeTimezone } from '@/hooks/useTimezone';
import { ApiError } from '@/lib/api';
import { useAuth, useLevel } from '@/store/auth';
import { Colors, FontSize, FontWeight, Radius, Spacing } from '@/theme';
import { announce } from '@/utils/a11y';
import { clampToMyDays, safeDayKeysBetween, safeTodayKey } from '@/utils/datetime';
import { errorText } from '@/utils/errors';
import { dropFloatNoise, formatDayKeyFriendly, formatNumber, parseTypedNumber } from '@/utils/format';
import { uuidV4 } from '@/utils/ids';
import { runningUnseen } from '@/utils/joinWindow';
import { resolveServerUrl } from '@/utils/url';

/* ------------------------------------------------------------------ utils */

/**
 * What is left of a day's cap, cut to the two decimals formatNumber prints:
 * 100 - 5.375 km is 94.625, which would print as "94,63", and typing that is
 * refused as over the cap. The epsilon keeps 0.29 (28.999... cents in floating
 * point) at 0.29. `value` comes through `dropFloatNoise` first, so a sum's noise
 * cannot leave it a hair under a whole cent.
 */
function floorCents(value: number): number {
  return Math.floor(value * 100 + 1e-9) / 100;
}

function quickAdds(maxPerEntry: number): number[] {
  const cap = Math.max(1, Math.floor(maxPerEntry));
  const presets = cap >= 400 ? [10, 25, 50] : cap >= 100 ? [5, 10, 25] : [1, 5, 10];
  return presets.filter((value) => value <= cap);
}

/* ----------------------------------------------------------------- screen */

export default function EntryModalScreen() {
  const params = useLocalSearchParams<{ id: string; day?: string; proof?: string }>();
  const id = typeof params.id === 'string' ? params.id : '';
  const level = useLevel();
  const serverUrl = useAuth((s) => s.serverUrl);
  const toast = useToast();
  const photo = useProofPhoto({ keepOffline: true });

  const query = useChallenge(id);
  const detail = query.data;
  const type: ChallengeType | undefined = detail ? getChallengeType(detail.challenge.typeKey) : undefined;
  const tz = useChallengeTimezone(detail);

  const today = safeTodayKey(tz);
  const yesterday = addDays(today, -1);
  const allKeys = detail ? safeDayKeysBetween(detail.challenge.startsAt, detail.challenge.endsAt, tz) : [];
  // the days the server scores me on: a friend in another zone than the
  // creator's would count a sliver of a day more, which the server refuses
  const windowKeys = clampToMyDays(allKeys, detail?.myDays);
  // today is that sliver: the first day is tomorrow, or the last was yesterday
  const todayCut = allKeys.includes(today) && !windowKeys.includes(today);
  // Steps go back a week like the server takes them: somebody who joined on
  // day two, or whose phone started counting mid-race, writes the days before.
  // Screen time goes back as far as the server takes a typed number: a late
  // joiner is scored from the day before their yes, and after a yes at 23:40
  // that day must still be writable tomorrow. Other typed counts keep today
  // and yesterday.
  const backfillDays =
    type?.metricType === 'auto_steps'
      ? LIMITS.STEPS_BACKFILL_DAYS
      : type?.metricType === 'manual_lower_is_better'
        ? LIMITS.MANUAL_BACKFILL_DAYS
        : LIMITS.MANUAL_PICKER_DAYS;
  const pickableDays = windowKeys
    .filter((day) => day <= today && diffDayKeys(day, today) <= backfillDays)
    .reverse();

  const requestedDay = typeof params.day === 'string' ? params.day : '';
  const initialDay = pickableDays.includes(requestedDay)
    ? requestedDay
    : todayCut
      ? (pickableDays[0] ?? today)
      : today;

  const addEntry = useAddEntry(id, { append: type?.metricType === 'manual_count' });
  const [dayKey, setDayKey] = useState<string | null>(null);
  const [raw, setRaw] = useState('');
  const [note, setNote] = useState('');
  const [proofUrl, setProofUrl] = useState<string | null>(null);
  // a photo picked with no connection: it goes up with the entry, now or from the queue
  const [proofLocalUri, setProofLocalUri] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // read on mount, not in render (impure for the React Compiler), as the çelınc screen does
  const [openedAt] = useState(() => Date.now());
  const uploading = photo.uploading;

  const close = () => (router.canGoBack() ? router.back() : router.replace('/(app)/(tabs)'));

  // a link without an id leaves the query disabled, so the spinner would never end
  if (!id) {
    return (
      <Screen scroll contentStyle={styles.content}>
        <EmptyState
          emoji="🫥"
          title="Çelınc bulunamadı"
          subtitle="Bu bağlantıda çelınc numarası yok. Çelıncı açıp oradan giriş yap."
          actionLabel="Kapat"
          onAction={close}
        />
      </Screen>
    );
  }

  if (query.isPending) {
    return (
      <Screen contentStyle={styles.center}>
        <Loading label="Çelınc yükleniyor..." />
      </Screen>
    );
  }

  // Only when nothing was ever loaded, or the server says the çelınc is gone: a
  // failed background refetch (TanStack sets `isError` but keeps `data`) used to
  // swap the form for this screen and take the value being typed with it.
  const missing = query.error instanceof ApiError && query.error.status === 404;
  if (!detail || !type || missing) {
    return (
      <Screen scroll contentStyle={styles.content}>
        <EmptyState
          emoji="🫥"
          title="Giriş yapılamıyor"
          subtitle={
            !detail || missing ? errorText(query.error, 'Çelınc bilgisi gelmedi.') : 'Bu çelıncın tipi tanınmadı.'
          }
          actionLabel="Kapat"
          onAction={close}
        />
      </Screen>
    );
  }

  const { challenge } = detail;
  const selectedDay = dayKey ?? initialDay;
  // the creator's switch is the rule (the server enforces exactly this); the
  // catalog flag only seeded that switch in the wizard
  const proofRequired = challenge.proofRequired;
  const emphasiseProof = proofRequired || params.proof === '1' || type.metricType === 'manual_lower_is_better';
  // "12.430" adım is twelve thousand; "12,5" adım is refused, not rounded
  const parsed = parseTypedNumber(raw, type.wholeNumbers === true);
  const value = typeof parsed === 'number' ? parsed : null;
  const chips = quickAdds(type.maxPerEntry);
  // two yeses past the start: running, the server just has not said so yet
  const notActive =
    challenge.status !== 'active' &&
    !runningUnseen(challenge, detail.participants.filter((p) => p.status === 'accepted').length, openedAt);
  const notPlaying = detail.me?.status !== 'accepted';
  const dayEntry = detail.myEntries.find((entry) => entry.dayKey === selectedDay);
  // the phone already reported this day: the server will answer 409 device_locked
  const deviceLocked = dayEntry?.source === 'usage_stats';
  // friends threw this step day out: only the phone writes it now (409 day_rejected)
  const stepsRejected =
    type.metricType === 'auto_steps' &&
    !!dayEntry &&
    detail.disputes.some((row) => row.entryId === dayEntry.id && row.status === 'upheld');
  // a phone reading thrown out never comes back through a sync either
  const stepsGone = stepsRejected && dayEntry?.status === 'rejected' && dayEntry.source !== 'manual';
  // A typed screen-time day friends threw out: the server keeps the row
  // `rejected` whatever is typed over it, so a new number would read "Yazıldı"
  // while the day goes on counting the penalty.
  const typedGone = type.metricType === 'manual_lower_is_better' && dayEntry?.status === 'rejected' && !deviceLocked;
  const dayLocked = deviceLocked || stepsRejected || typedGone;
  const dayLabel = formatDayKeyFriendly(selectedDay, today, yesterday);
  // "8 Ekim" keeps its capital in a sentence, "Bugün" does not
  const dayWord = selectedDay === today ? 'bugün' : selectedDay === yesterday ? 'dün' : dayLabel;

  /**
   * `manual_count` appends, so the server rejects anything that pushes the day's
   * SUM past `maxPerDay` (400 `daily_cap`). The quick-add chips on the detail
   * screen already know this; without the same check here a legal single value
   * round-trips to a server error.
   */
  const appends = type.metricType === 'manual_count';
  const dayTotal = appends
    ? detail.myEntries
        .filter((entry) => entry.dayKey === selectedDay && entry.status !== 'rejected')
        .reduce((sum, entry) => sum + entry.value, 0)
    : 0;
  const remaining = appends ? Math.max(0, dropFloatNoise(type.maxPerDay - dayTotal)) : type.maxPerEntry;
  const ceiling = Math.min(type.maxPerEntry, remaining);
  // what the screen says is left: never a cent more than the check below takes
  const left = floorCents(remaining);

  const bump = (delta: number) => {
    const next = Math.min(ceiling, dropFloatNoise((value ?? 0) + delta));
    setRaw(String(next).replace('.', ','));
    setError(null);
  };

  const pick = async (from: 'camera' | 'library') => {
    setError(null);
    const picked = await photo.pick(from);
    if (picked?.url) {
      setProofUrl(picked.url);
      setProofLocalUri(null);
      toast({ title: 'Kanıt yüklendi', body: 'Fotoğraf girişe eklendi.', kind: 'success' });
    } else if (picked?.localUri) {
      setProofLocalUri(picked.localUri);
      setProofUrl(null);
      toast({ title: 'Fotoğraf telefonda', body: 'Bağlantı gelince girişle birlikte gider.', kind: 'info' });
    }
  };

  const removeProof = () => {
    setProofUrl(null);
    setProofLocalUri(null);
  };

  /** Above "Kaydet", and read out: a screen reader's focus stays on the button. */
  const fail = (message: string) => {
    setError(message);
    announce(message);
  };

  const submit = async () => {
    if (parsed === 'fraction') {
      fail('Küsurat olmaz, tam sayı yaz.');
      return;
    }
    if (value === null) {
      fail('Bir sayı yaz kanka.');
      return;
    }
    if (value > type.maxPerEntry) {
      fail(
        `Tek girişte en fazla ${formatNumber(type.maxPerEntry)} ${type.unitTr} yazabilirsin. Fazlasını ayrı giriş yap.`
      );
      return;
    }
    if (value <= 0 && type.direction === 'higher') {
      fail('Sıfırdan büyük bir sayı yaz.');
      return;
    }
    // a hair of float noise in what was typed is not over the cap
    if (appends && value > remaining + 1e-9) {
      fail(
        left <= 0
          ? `${dayLabel} için günlük tavan doldu (${formatNumber(type.maxPerDay)} ${type.unitTr}).`
          : `${dayLabel} için ${formatNumber(left)} ${type.unitTr} kaldı. Günlük tavan ${formatNumber(type.maxPerDay)} ${type.unitTr}.`
      );
      return;
    }
    if (proofRequired && !proofUrl && !proofLocalUri) {
      fail(t('proof_needed', level));
      return;
    }
    try {
      const response = await addEntry.mutateAsync({
        dayKey: selectedDay,
        value,
        source: 'manual',
        note: note.trim() ? note.trim() : undefined,
        proofUrl: proofUrl ?? undefined,
        proofLocalUri: proofUrl ? undefined : (proofLocalUri ?? undefined),
        clientTime: new Date().toISOString(),
        // append metrics get an idempotency key: a request that timed out on the
        // way back and is replayed from the queue must not count twice
        sessionId: appends ? uuidV4() : undefined,
      });
      toast(
        response.queued
          ? {
              // parked in the offline queue: the standings do not move yet
              title: 'Sıraya alındı',
              body: `${formatNumber(value)} ${type.unitTr} · bağlantı gelince gönderilecek.`,
              kind: 'info',
            }
          : {
              title: 'Yazıldı',
              body: `${formatNumber(value)} ${type.unitTr} · ${dayWord}`,
              kind: 'success',
            }
      );
      close();
    } catch (err) {
      fail(errorText(err, 'Giriş kaydedilemedi.'));
    }
  };
  const proofSource = proofUrl ? resolveServerUrl(proofUrl, serverUrl) : proofLocalUri;

  return (
    <Screen scroll keyboard safeBottom contentStyle={styles.content}>
      <View style={styles.header}>
        <View style={styles.headerBody}>
          <Text variant="title" numberOfLines={1}>
            {type.emoji} {challenge.title || type.nameTr}
          </Text>
          <Text variant="tiny" muted numberOfLines={1}>
            {type.metricType === 'manual_lower_is_better' ? 'Günlük değerini gir' : 'Yeni giriş'} ·{' '}
            {type.unitTr}
          </Text>
        </View>
        <Button title="Kapat" variant="ghost" size="sm" onPress={close} />
      </View>
      {query.isRefetchError ? (
        <Text variant="tiny" faint style={styles.stale}>
          Sunucuya ulaşamıyorum, gördüğün son bilinen hali. Kaydedersen giriş sıraya alınır, bağlantı gelince gider.
        </Text>
      ) : null}

      {notActive || notPlaying || dayLocked ? (
        <Card edgeColor={Colors.danger}>
          <Text variant="small">
            {notActive
              ? 'Bu çelınc şu an aktif değil, giriş kabul edilmiyor.'
              : notPlaying
                ? 'Bu çelıncta oyuncu değilsin, giriş yapamazsın.'
                : deviceLocked
                  ? `${dayLabel} için değeri telefon kendisi okudu, elle değiştirilemez.`
                  : typedGone
                    ? `${dayLabel} için yazdığını kankalar itirazla yaktı. O gün, girmediğin günler gibi ${formatNumber(type.missingDayPenalty ?? type.maxPerDay)} ${type.unitTr} sayılır; artık elle değiştirilemez.`
                    : stepsGone
                      ? `${dayLabel} için telefonun saydığını kankalar itirazla yaktı. O güne artık bir şey yazılmaz.`
                      : `${dayLabel} için yazdığını kankalar itirazla yaktı. O güne artık sadece telefonun saydığı adım yazılır.`}
          </Text>
        </Card>
      ) : null}

      {/* ------------------------------------------------------- value */}
      <Card>
        <Text variant="label" style={styles.label}>
          Değer
        </Text>
        <View style={styles.valueRow}>
          <Input
            value={raw}
            onChangeText={(text) => {
              setRaw(text);
              setError(null);
            }}
            placeholder="0"
            // its label is the "Değer" above, outside the Input: unnamed, a screen reader said "0"
            accessibilityLabel={`Değer (${type.unitTr})`}
            keyboardType={Platform.OS === 'web' ? 'default' : 'decimal-pad'}
            inputMode="decimal"
            style={styles.valueInput}
            suffix={type.unitTr}
            containerStyle={styles.valueField}
            maxLength={9}
          />
        </View>
        <View style={styles.chipRow}>
          {chips.map((amount) => (
            <Chip
              key={amount}
              label={`+${formatNumber(amount)}`}
              color={Colors.yellow}
              onPress={() => bump(amount)}
            />
          ))}
          {raw ? <Chip label="Temizle" color={Colors.textMuted} onPress={() => setRaw('')} /> : null}
        </View>
        <Text variant="tiny" faint style={styles.hint}>
          Tek girişte en fazla {formatNumber(type.maxPerEntry)} {type.unitTr} · günlük tavan{' '}
          {formatNumber(type.maxPerDay)} {type.unitTr}
        </Text>
        {appends ? (
          <Text
            variant="tiny"
            color={left <= 0 ? Colors.danger : Colors.textFaint}
            style={styles.hint}>
            {left <= 0
              ? `${dayLabel} için tavan doldu (${formatNumber(dayTotal)} ${type.unitTr} girdin).`
              : `${dayLabel} için kalan: ${formatNumber(left)} ${type.unitTr}.`}
          </Text>
        ) : null}
      </Card>

      {/* --------------------------------------------------------- day */}
      <Card>
        <Text variant="label" style={styles.label}>
          Hangi gün
        </Text>
        {pickableDays.length > 2 ? (
          <View style={styles.dayChips}>
            {pickableDays.map((day) => (
              <Chip
                key={day}
                label={formatDayKeyFriendly(day, today, yesterday)}
                selected={day === selectedDay}
                color={day === selectedDay ? Colors.accent : Colors.textMuted}
                onPress={() => {
                  setDayKey(day);
                  setError(null);
                }}
              />
            ))}
          </View>
        ) : pickableDays.length === 2 ? (
          <SegmentedControl
            options={pickableDays.map((day) => ({ value: day, label: formatDayKeyFriendly(day, today, yesterday) }))}
            value={selectedDay}
            onChange={(next) => {
              setDayKey(next);
              setError(null);
            }}
          />
        ) : (
          <Text variant="small" muted>
            {!todayCut
              ? 'Sadece bugüne giriş yapabilirsin.'
              : pickableDays.length > 0
                ? 'Sadece düne giriş yapabilirsin, bugün sende sayılmıyor.'
                : 'Herkes aynı sayıda gün oynasın diye bugün sende sayılmıyor, ilk günün yarın.'}
          </Text>
        )}
      </Card>

      {/* -------------------------------------------------------- proof */}
      <Card edgeColor={emphasiseProof ? Colors.yellow : undefined}>
        <Text variant="label" style={styles.label}>
          Kanıt {proofRequired ? '(zorunlu)' : '(isteğe bağlı)'}
        </Text>
        {emphasiseProof ? (
          <Text variant="small" muted style={styles.hint}>
            {t('proof_needed', level)}
          </Text>
        ) : null}

        {proofUrl || proofLocalUri ? (
          <View style={styles.proofWrap}>
            {proofSource ? (
              <Image
                source={{ uri: proofSource }}
                style={styles.proofPreview}
                contentFit="cover"
                transition={120}
              />
            ) : null}
            {!proofUrl ? (
              <Text variant="tiny" faint>
                Fotoğraf henüz gitmedi, telefonda bekliyor. Kaydedince girişle birlikte gider.
              </Text>
            ) : null}
            <Button title="Fotoğrafı kaldır" variant="ghost" size="sm" onPress={removeProof} />
          </View>
        ) : (
          <View style={styles.row}>
            {Platform.OS !== 'web' ? (
              <Button
                title="Kamera"
                icon="📷"
                variant="secondary"
                size="md"
                style={styles.grow}
                loading={uploading}
                onPress={() => void pick('camera')}
              />
            ) : null}
            <Button
              title="Galeri"
              icon="🖼️"
              variant="secondary"
              size="md"
              style={styles.grow}
              loading={uploading}
              onPress={() => void pick('library')}
            />
          </View>
        )}
      </Card>

      {/* --------------------------------------------------------- note */}
      <Card>
        <Text variant="label" style={styles.label}>
          Not (isteğe bağlı)
        </Text>
        <Input
          value={note}
          onChangeText={setNote}
          placeholder="Akşam koşusu, park turu..."
          accessibilityLabel="Not (isteğe bağlı)"
          maxLength={LIMITS.NOTE_MAX}
          multiline
          hint={`${note.length}/${LIMITS.NOTE_MAX}`}
        />
      </Card>

      {error ? (
        <Text variant="small" color={Colors.danger} style={styles.error}>
          {error}
        </Text>
      ) : null}

      <Button
        title="Kaydet"
        size="xl"
        fullWidth
        loading={addEntry.isPending}
        disabled={uploading || notActive || notPlaying || dayLocked || (todayCut && pickableDays.length === 0)}
        onPress={() => void submit()}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  content: { gap: Spacing.lg, paddingVertical: Spacing.lg },
  center: { justifyContent: 'center' },
  header: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm },
  headerBody: { flex: 1, gap: 2 },
  label: { marginBottom: Spacing.sm },
  valueRow: { flexDirection: 'row', alignItems: 'center' },
  valueField: { flex: 1 },
  valueInput: {
    fontSize: FontSize.huge,
    fontWeight: FontWeight.black,
    color: Colors.text,
    paddingVertical: Spacing.sm,
  },
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.sm, marginTop: Spacing.md },
  dayChips: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.sm },
  hint: { marginTop: Spacing.sm },
  row: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm },
  grow: { flex: 1 },
  proofWrap: { gap: Spacing.sm },
  proofPreview: {
    width: '100%',
    height: 200,
    borderRadius: Radius.md,
    backgroundColor: Colors.surfaceHigh,
  },
  error: { marginTop: -Spacing.sm },
  stale: { marginTop: -Spacing.sm },
});

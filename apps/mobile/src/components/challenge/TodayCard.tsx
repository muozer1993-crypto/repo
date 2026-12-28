import type { ChallengeDetail, ChallengeType, Entry, VulgarityLevel } from '@koydum/shared';
import { LIMITS, diffDayKeys, t } from '@koydum/shared';
import { router } from 'expo-router';
import { useEffect, useState } from 'react';
import { AppState, StyleSheet, View } from 'react-native';

import { Button } from '@/components/Button';
import { Card } from '@/components/Card';
import { Chip } from '@/components/Chip';
import { Text } from '@/components/Text';
import { useToast } from '@/components/Toast';
import { UsageAccessHelp } from '@/components/UsageAccessHelp';
import { useAddEntry } from '@/hooks/queries';
import { CHECKIN_QUEUED_TOAST } from '@/hooks/today';
import { useApi } from '@/hooks/useApi';
import { useQueryClient } from '@tanstack/react-query';
import { openAppSettings } from '@/services/deviceHealth';
import { pendingForChallenge } from '@/services/offlineQueue';
import { recordingSince } from '@/services/recordingSteps';
import { skipTodayCheckinReminder } from '@/services/reminders';
import {
  getScreenTimeAvailability,
  getTodayScreenMinutes,
  requestScreenTimePermission,
  usageAccessMayBeRestricted,
  type ScreenTimeAvailability,
} from '@/services/screenTime';
import { syncScreenTimeNow } from '@/services/screenTimeSync';
import { getStepAvailability, getTodaySteps, type StepAvailability } from '@/services/steps';
import { syncStepsNow } from '@/services/stepSync';
import { useAuth } from '@/store/auth';
import { Colors, Spacing } from '@/theme';
import { byLevel } from '@/utils/levelCopy';
import { cutShortOn } from '@/utils/datetime';
import { errorText } from '@/utils/errors';
import { dropFloatNoise, formatDayKeyFriendly, formatMinutes, formatNumber, formatTime } from '@/utils/format';
import { uuidV4 } from '@/utils/ids';
import { PHONE_SOURCES, quickAdds } from '@/utils/todayJob';
import { upperTr } from '@/utils/turkish';

/**
 * What the reader does TODAY in a running çelınc: the number so far and the
 * button that moves it, one component per metric type. Lives outside the
 * çelınc screen's file so that screen stays readable; the screen mounts it
 * only for an accepted player of a çelınc that takes entries.
 */

function nowIso(): string {
  return new Date().toISOString();
}

export interface TodayCardProps {
  id: string;
  detail: ChallengeDetail;
  type: ChallengeType;
  level: VulgarityLevel;
  today: string;
  yesterday: string;
  dayKeys: string[];
  /** the account's IANA zone — the one the server counts days and deadlines in */
  tz: string;
}

export function TodayCard(props: TodayCardProps) {
  const { type } = props;
  return (
    <Card edgeColor={Colors.accent}>
      <Text variant="label" style={styles.sectionLabel}>
        Senin sıran
      </Text>
      {type.metricType === 'auto_steps' ? <StepsAction {...props} /> : null}
      {type.metricType === 'focus_minutes' ? <FocusAction {...props} /> : null}
      {/* a new day is a new button: "sırada" from last night's tap is not about today */}
      {type.metricType === 'checkin_deadline' ? <CheckinAction key={props.today} {...props} /> : null}
      {type.metricType === 'daily_boolean' ? <BooleanAction {...props} /> : null}
      {type.metricType === 'manual_count' ? <CountAction {...props} /> : null}
      {type.metricType === 'manual_lower_is_better' ? <LowerAction {...props} /> : null}
    </Card>
  );
}

function openEntryModal(id: string, dayKey: string, proof?: boolean) {
  router.push({
    pathname: '/challenge/[id]/entry',
    params: { id, day: dayKey, proof: proof ? '1' : '0' },
  });
}

/* auto_steps ------------------------------------------------------------- */

function StepsAction({ id, detail, type, today, yesterday, dayKeys }: TodayCardProps) {
  const api = useApi();
  const toast = useToast();
  const queryClient = useQueryClient();
  const refreshMe = useAuth((s) => s.refreshMe);
  const [availability, setAvailability] = useState<StepAvailability | null>(null);
  const [deviceSteps, setDeviceSteps] = useState<number | null>(null);
  const [since, setSince] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);

  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const next = await getStepAvailability();
        if (alive) setAvailability(next);
      } catch {
        if (alive) setAvailability({ available: false, reason: 'error' });
      }
    })();
    void recordingSince()
      .then((day) => {
        if (alive) setSince(day);
      })
      .catch(() => {
        // without it the screen simply does not explain the empty days
      });
    return () => {
      alive = false;
    };
  }, []);

  const recorded = detail.myEntries.find((entry) => entry.dayKey === today);
  const readable = availability?.available === true;
  const serverSteps = recorded?.value;
  // The phone is read again whenever the server's number for today moves (this
  // card's sync, the one every foreground runs, a background run the poll picks
  // up) and when the day turns: a reading kept from the mount put "Telefon 4.000
  // diyor, sunucuda 4.300 yazıyor" under a sync that had just sent the 4.300.
  useEffect(() => {
    if (!readable) return;
    let alive = true;
    getTodaySteps()
      .then((value) => {
        if (alive) setDeviceSteps(value);
      })
      .catch(() => {
        // the last reading stays
      });
    return () => {
      alive = false;
    };
  }, [readable, serverSteps, today]);
  /**
   * Today's row friends threw out (an upheld itiraz) counts for nothing, and
   * Sıralama has me at 0 for it. A phone's row stays out for good; a typed one
   * gives way to the phone's count at the next sync (services/deviceSync), so
   * that count is today's then, as on a day with no row yet.
   */
  const thrownOut = recorded?.status === 'rejected';
  const phoneRowOut = thrownOut && PHONE_SOURCES.has(recorded.source);
  const shownSteps = thrownOut ? (phoneRowOut ? null : deviceSteps) : (recorded?.value ?? deviceSteps ?? 0);
  const approximate = availability?.available === true && availability.approximate;
  const unavailable = availability !== null && !availability.available;
  const bothSyncAndTyped = !unavailable && approximate;
  /**
   * Past days of the race with nothing on them that the server still takes a
   * typed number for: the days before an invite was accepted, or before this
   * phone started recording, stay 0 otherwise. Today is still being walked,
   * and a day friends threw out is the phone's to bring back, not a typed one.
   */
  const missingDays = dayKeys.filter(
    (day) =>
      day < today &&
      diffDayKeys(day, today) <= LIMITS.STEPS_BACKFILL_DAYS &&
      !detail.myEntries.some((entry) => entry.dayKey === day && (entry.value > 0 || entry.status === 'rejected'))
  );
  // the phone has no data before its first recording day (services/recordingSteps)
  const startedOn = since && missingDays.some((day) => day < since) ? sinceWord(since, today, yesterday) : null;

  const sync = async () => {
    setSyncing(true);
    try {
      // one sync fans out to every auto_steps çelınc, so it refreshes the list
      // and me.stats too — not just this screen
      const result = await syncStepsNow({ client: api, queryClient, refreshMe });
      if (result.days === 0) {
        toast({
          title: 'Sayacak adım yok',
          body: 'Telefon henüz adım vermedi. Biraz yürü, sonra tekrar dene.',
          kind: 'info',
        });
        return;
      }
      toast({
        title: 'Adımlar gitti',
        body: `${formatNumber(result.updated)} gün güncellendi.`,
        kind: 'success',
      });
    } catch (error) {
      toast({ title: 'Senkron olmadı', body: errorText(error, 'Adımlar gönderilemedi.'), kind: 'danger' });
    } finally {
      setSyncing(false);
    }
  };

  return (
    <View style={styles.actionBody}>
      <View style={styles.bigValueRow}>
        <Text variant="huge" numberOfLines={1} adjustsFontSizeToFit>
          {shownSteps === null ? '—' : formatNumber(shownSteps)}
        </Text>
        <Text variant="small" muted style={styles.bigValueUnit}>
          {type.unitTr} · bugün
        </Text>
      </View>

      {thrownOut ? (
        <Text variant="tiny" faint>
          {phoneRowOut
            ? 'Telefonun bugün saydığını kankalar itirazla yaktı. Bugüne artık bir şey yazılmaz.'
            : deviceSteps !== null && syncWouldMove(recorded, deviceSteps)
              ? 'Bugün yazdığını kankalar itirazla yaktı. Senkronlayınca yerine telefonun saydığı yazılır.'
              : 'Bugün yazdığını kankalar itirazla yaktı. Bugüne artık sadece telefonun saydığı adım yazılır.'}
        </Text>
      ) : recorded && deviceSteps !== null && syncWouldMove(recorded, deviceSteps) ? (
        <Text variant="tiny" faint>
          Telefon {formatNumber(deviceSteps)} diyor, sunucuda {formatNumber(recorded.value)} yazıyor. Senkronla.
        </Text>
      ) : null}

      {/* Both, one under the other: half a 360 dp card leaves "SENKRONLA" beside
          its icon too little room, and it broke inside the word. */}
      <View style={bothSyncAndTyped ? styles.buttonStack : styles.buttonRow}>
        {!unavailable ? (
          <Button
            title="Senkronla"
            icon="🔄"
            size="md"
            style={bothSyncAndTyped ? undefined : styles.grow}
            fullWidth={bothSyncAndTyped}
            loading={syncing}
            disabled={availability === null}
            onPress={() => void sync()}
          />
        ) : null}
        {approximate || unavailable ? (
          <Button
            title="Beyan et"
            icon="✍️"
            variant={availability?.available ? 'secondary' : 'primary'}
            size="md"
            style={bothSyncAndTyped ? undefined : styles.grow}
            fullWidth={bothSyncAndTyped}
            onPress={() => openEntryModal(id, today)}
          />
        ) : null}
      </View>

      {missingDays.length > 0 ? (
        <Button
          title="Eksik günü yaz"
          icon="📅"
          variant="secondary"
          size="md"
          fullWidth
          onPress={() => openEntryModal(id, missingDays[0])}
        />
      ) : null}

      {approximate ? (
        <Text variant="tiny" faint>
          Yaklaşık (uygulama açıkken sayılıyor). Sayaç eksik kalırsa değeri elle gir.
        </Text>
      ) : null}
      {startedOn ? (
        <Text variant="tiny" faint>
          {`Telefon adım saymaya ${startedOn} başladı, öncesini bilmiyor. O günleri elle yaz; telefon sonradan daha çok sayarsa onunki geçer.`}
        </Text>
      ) : null}
      {unavailable ? (
        <Text variant="tiny" faint>
          {stepsReason(availability)} Skorun sıfır kalmasın diye günlük adımını elle girebilirsin.
        </Text>
      ) : null}
    </View>
  );
}

/**
 * Whether a sync would change today's step row, so the card may ask for one:
 * the server raises a step day with the phone's count and never lowers it,
 * leaves a typed number friends are disputing to the itiraz, and puts the
 * phone's count in place of a typed one they threw out (services/deviceSync).
 */
function syncWouldMove(recorded: Entry, phoneSteps: number): boolean {
  const typed = !PHONE_SOURCES.has(recorded.source);
  if (recorded.status === 'rejected') return typed && phoneSteps > 0;
  if (recorded.status === 'disputed' && typed) return false;
  return phoneSteps > recorded.value;
}

/** "bugün" / "dün" / "1 Ekim günü": the day the phone started counting, mid-sentence. */
function sinceWord(since: string, today: string, yesterday: string): string {
  if (since === today) return 'bugün';
  if (since === yesterday) return 'dün';
  return `${formatDayKeyFriendly(since, today, yesterday)} günü`;
}

function stepsReason(availability: StepAvailability | null): string {
  if (!availability || availability.available) return '';
  switch (availability.reason) {
    case 'web':
      return 'Adımlar telefondan sayılıyor, tarayıcıda sayaç yok.';
    case 'no-sensor':
      return 'Bu cihazda adım sensörü yok.';
    case 'denied':
      return 'Adım izni verilmedi.';
    case 'health-connect-missing':
      return 'Health Connect kurulu değil.';
    default:
      return availability.detail ?? 'Adımlar okunamadı.';
  }
}

/* focus_minutes ---------------------------------------------------------- */

function FocusAction({ id, detail, level, today }: TodayCardProps) {
  const todayMinutes = detail.myEntries
    .filter((entry) => entry.dayKey === today && entry.status !== 'rejected')
    .reduce((sum, entry) => sum + entry.value, 0);

  return (
    <View style={styles.actionBody}>
      <View style={styles.bigValueRow}>
        <Text variant="huge" numberOfLines={1} adjustsFontSizeToFit>
          {formatMinutes(todayMinutes)}
        </Text>
        <Text variant="small" muted style={styles.bigValueUnit}>
          bugün odak
        </Text>
      </View>
      <Text variant="tiny" faint>
        {t('focus_start', level)}
      </Text>
      <Button
        title="Odak seansı başlat"
        icon="🎯"
        size="lg"
        fullWidth
        onPress={() => router.push({ pathname: '/focus/[id]', params: { id } })}
      />
    </View>
  );
}

/* checkin_deadline ------------------------------------------------------- */

/**
 * A parked check-in has not counted yet. The server judges it when it arrives,
 * at the tap only when it was asleep then (SPEC 2.3), so "Saatinde geldin" here
 * was a promise nobody could keep. An app left open sends it by itself once the
 * server answers (NotificationBridge), so "uygulamayı aç" told someone looking
 * at it to do what they were doing; a second tap is still the sure way, and
 * keeps the first tap's time.
 */
const CHECKIN_QUEUED =
  'Sunucuya ulaşamadım. Sunucu uyuyorsa bastığın saat sayılır, telefonun çekmiyorsa gittiği saat. Bağlantı gelince kendiliğinden gider; saat dolmadan emin olmak için Geldim’e tekrar bas.';
/**
 * The toast's own, short: the card's copy is too long to take in from a toast
 * (its two lines once cut it before "kendiliğinden gider"), and on a 360x640
 * phone the card is below the button, out of view.
 */

function CheckinAction({ id, detail, level, today, tz, dayKeys }: TodayCardProps) {
  const addEntry = useAddEntry(id);
  const toast = useToast();
  const [result, setResult] = useState<'ok' | 'late' | 'queued' | null>(null);

  const entry = detail.myEntries.find((e) => e.dayKey === today);
  const done = !!entry;
  // Friends upheld an itiraz on it: the morning counts for nothing, and a
  // second "Geldim" is refused all the same (409 already_checked_in).
  const rejected = entry?.status === 'rejected';
  const deadline = detail.challenge.deadlineTime;
  // The end can come before today's deadline: in London an Istanbul
  // erken_yat's last evening ends at 20:59, and a 22:30 tap is refused.
  const cutAt = deadline ? cutShortOn(detail.challenge.endsAt, today, tz, deadline) : null;
  // Another zone than the creator's can hold one deadline more than the
  // creator has; the server leaves it out of my days (`myDays`) and refuses
  // a "Geldim" on it.
  const todayInside = done || dayKeys.length === 0 || dayKeys.includes(today);
  const myFirstDay = dayKeys[0];

  if (!todayInside) {
    return (
      <View style={styles.actionBody}>
        <Text variant="small" muted>
          {myFirstDay !== undefined && today < myFirstDay
            ? 'Herkes aynı sayıda check-in yapsın diye bugün sende sayılmıyor, ilk check-in günün yarın.'
            : 'Herkes aynı sayıda check-in yapsın diye bugün sende sayılmıyor, son check-in günün dündü.'}
        </Text>
      </View>
    );
  }

  const checkIn = async () => {
    try {
      // Another tap while the first one waits replaces it in the queue but keeps
      // its time: that is when "Geldim" was pressed, and what a server that
      // slept through it goes by.
      const parked = (await pendingForChallenge(id, useAuth.getState().token)).find(
        (item) => item.body.source === 'checkin' && item.body.dayKey === today
      );
      const response = await addEntry.mutateAsync({
        dayKey: today,
        value: 1,
        source: 'checkin',
        clientTime: parked?.body.clientTime ?? nowIso(),
      });
      if (response.queued || !response.entry) {
        // Not in yet, so today's 30-minutes-left poke stays: tapping it brings
        // the app to the front, which sends the queue before the deadline.
        setResult('queued');
        toast({ title: 'Check-in gitmedi, sırada', body: CHECKIN_QUEUED_TOAST, kind: 'danger' });
        return;
      }
      // the server has it: the poke must not ring
      void skipTodayCheckinReminder(id, tz);
      const late = response.entry.late === true || response.entry.value <= 0;
      setResult(late ? 'late' : 'ok');
      toast({
        title: late ? 'Geç kaldın' : 'Geldin!',
        body: t(late ? 'checkin_late' : 'checkin_ok', level),
        kind: late ? 'danger' : 'success',
      });
    } catch (error) {
      toast({ title: 'Check-in olmadı', body: errorText(error, 'Kaydedilemedi.'), kind: 'danger' });
    }
  };

  const settled = done ? (entry && entry.value > 0 ? 'ok' : 'late') : null;
  // once the parked one lands, the server's verdict replaces "sırada"; an
  // itiraz upheld later in the day replaces even this mount's own "Geldin!"
  const shown = rejected ? 'rejected' : result === 'queued' && settled ? settled : (result ?? settled);

  return (
    <View style={styles.actionBody}>
      {cutAt ? (
        <Text variant="small" muted>
          Bugünün sınırı: <Text variant="small" bold>{formatTime(detail.challenge.endsAt, tz)}</Text>. Çelınc saat {deadline}{' '}
          olmadan bitiyor, ondan önce bas.
        </Text>
      ) : deadline ? (
        <Text variant="small" muted>
          Bugünün sınırı: <Text variant="small" bold>{deadline}</Text>
        </Text>
      ) : null}
      <Button
        title={rejected ? 'İtirazla düştü' : done ? 'Bugün geldin ✅' : 'Geldim'}
        size="xl"
        fullWidth
        variant={done ? 'secondary' : 'primary'}
        loading={addEntry.isPending}
        disabled={done}
        onPress={() => void checkIn()}
      />
      {shown === 'rejected' ? (
        <Text variant="small" color={Colors.danger}>
          Kankalar bugünkü check-in’ine itiraz etti, gün sayılmıyor. Artık değiştirilemez.
        </Text>
      ) : shown === 'queued' ? (
        <Text variant="small" color={Colors.danger}>
          {CHECKIN_QUEUED}
        </Text>
      ) : shown ? (
        <Text variant="small" color={shown === 'late' ? Colors.danger : Colors.success}>
          {t(shown === 'late' ? 'checkin_late' : 'checkin_ok', level)}
        </Text>
      ) : (
        <Text variant="tiny" faint>
          Check-in sadece bugün için sayılır. Yarın yeniden basacaksın.
        </Text>
      )}
      {entry ? (
        <Text variant="tiny" faint>
          Kayıt saati: {formatTime(entry.createdAt, tz)}
        </Text>
      ) : null}
    </View>
  );
}

/* daily_boolean ---------------------------------------------------------- */

function BooleanAction({ id, detail, type, level, today, yesterday, dayKeys }: TodayCardProps) {
  const addEntry = useAddEntry(id);
  const toast = useToast();
  const [busyDay, setBusyDay] = useState<string | null>(null);

  const entryFor = (dayKey: string) => detail.myEntries.find((e) => e.dayKey === dayKey);
  const todayEntry = entryFor(today);
  const yesterdayEntry = entryFor(yesterday);
  const yesterdayInside = dayKeys.includes(yesterday);
  // A friend in another zone than the creator's can be on a sliver of a day
  // the server does not score (`myDays`): a tap on it would only be refused.
  const todayInside = dayKeys.length === 0 || dayKeys.includes(today);
  const myFirstDay = dayKeys[0];
  // A shared "Yaptım / Yapmadım" read backwards in the don't-do-it types: no
  // cigarette, "Yapmadım", a clean day lost. Each type names its own answers.
  const yes = type.yesTr ?? 'Yaptım';
  const no = type.noTr ?? 'Yapmadım';

  const send = async (dayKey: string, value: 0 | 1) => {
    setBusyDay(dayKey);
    try {
      const response = await addEntry.mutateAsync({
        dayKey,
        value,
        source: 'manual',
        clientTime: nowIso(),
      });
      if (response.queued) {
        // parked offline: the standings do not move until the queue drains
        toast({
          title: 'Sıraya alındı',
          body: 'Şu an sunucuya ulaşamadım. Bağlantı gelince gönderilecek.',
          kind: 'info',
        });
        return;
      }
      // "yaptın" / "yapmadın" would be backwards again in most types, so the
      // toast speaks of the day; after a 0 it says the other button still works
      toast(
        value === 1
          ? {
              title: byLevel(level, 'Kaydedildi', 'Tamamdır', 'Gün cebinde 🍆'),
              body: byLevel(level, 'Gün hanene yazıldı.', 'Gün yazıldı. Yarın yine bekleriz.', 'Bir gün daha yazıldı. Alışıyosun lan.'),
              kind: 'success',
            }
          : {
              title: byLevel(level, 'Kaydedildi', 'Gün yandı', 'Gün gitti lan'),
              body: byLevel(
                level,
                'Gün sayılmayacak. Yanlış bastıysan diğer düğmeyle değiştirebilirsin.',
                'Yanlış bastıysan diğerine dokun, değiştirebilirsin.',
                'Yanlış bastıysan diğerine dokun, düzelir.'
              ),
              kind: 'info',
            }
      );
    } catch (error) {
      toast({ title: 'Kaydedilemedi', body: errorText(error, 'Giriş gitmedi.'), kind: 'danger' });
    } finally {
      setBusyDay(null);
    }
  };

  return (
    <View style={styles.actionBody}>
      {type.askTr ? (
        <Text variant="small" muted>
          {type.askTr}
        </Text>
      ) : null}
      {todayInside ? (
        <BooleanRow
          label="Bugün"
          yes={yes}
          no={no}
          value={todayEntry?.value}
          rejected={todayEntry?.status === 'rejected'}
          busy={busyDay === today}
          onYes={() => void send(today, 1)}
          onNo={() => void send(today, 0)}
        />
      ) : (
        <Text variant="small" muted>
          {myFirstDay !== undefined && today < myFirstDay
            ? 'Herkes aynı sayıda gün oynasın diye bugün sende sayılmıyor, ilk günün yarın.'
            : 'Herkes aynı sayıda gün oynasın diye bugün sende sayılmıyor, son günün dündü.'}
        </Text>
      )}
      {/* still there once answered: the server keeps one row per day and takes
          yesterday's again, so a wrong tap last night can be put right */}
      {yesterdayInside ? (
        <BooleanRow
          label={yesterdayEntry ? 'Dün' : 'Dün (boş kalmış)'}
          yes={yes}
          no={no}
          value={yesterdayEntry?.value}
          rejected={yesterdayEntry?.status === 'rejected'}
          busy={busyDay === yesterday}
          onYes={() => void send(yesterday, 1)}
          onNo={() => void send(yesterday, 0)}
        />
      ) : null}
    </View>
  );
}

function BooleanRow({
  label,
  yes,
  no,
  value,
  rejected,
  busy,
  onYes,
  onNo,
}: {
  label: string;
  /** the type's two answers, without their ✅ / ❌ */
  yes: string;
  no: string;
  value: number | undefined;
  /** friends upheld an itiraz on this day: it counts for nothing and the server keeps it that way */
  rejected?: boolean;
  busy: boolean;
  onYes: () => void;
  onNo: () => void;
}) {
  const done = value !== undefined;
  return (
    <View style={styles.boolBlock}>
      <View style={styles.boolHeader}>
        <Text variant="label">{label}</Text>
        {/* outlined, like the card's "İPTAL": filled, the chip writes white on
            textFaint's grey, too light a ground for white to read */}
        {rejected ? (
          <Chip label="İTİRAZLA DÜŞTÜ" color={Colors.textFaint} size="sm" />
        ) : done ? (
          <Chip
            label={upperTr(value === 1 ? yes : no)}
            color={value === 1 ? Colors.success : Colors.danger}
            size="sm"
            filled
          />
        ) : null}
      </View>
      {rejected ? (
        <Text variant="tiny" faint>
          Kankalar bu güne itiraz etti, gün sayılmıyor. Artık değiştirilemez.
        </Text>
      ) : (
        <View style={styles.buttonRow}>
          <Button
            title={`${yes} ✅`}
            size="md"
            style={styles.grow}
            variant={value === 1 ? 'success' : 'primary'}
            loading={busy}
            onPress={onYes}
          />
          <Button
            title={`${no} ❌`}
            size="md"
            style={styles.grow}
            variant={value === 0 ? 'danger' : 'secondary'}
            disabled={busy}
            onPress={onNo}
          />
        </View>
      )}
    </View>
  );
}

/* manual_count ----------------------------------------------------------- */

function CountAction({ id, detail, type, today }: TodayCardProps) {
  const addEntry = useAddEntry(id, { append: true });
  const toast = useToast();
  const [busy, setBusy] = useState<number | null>(null);

  const todayTotal = detail.myEntries
    .filter((entry) => entry.dayKey === today && entry.status !== 'rejected')
    .reduce((sum, entry) => sum + entry.value, 0);
  // without JavaScript's float noise, like the entry form: 14,4 + 59,7 + 15,9
  // km left a hair under 10 and greyed out a "+10" the server takes
  const remaining = Math.max(0, dropFloatNoise(type.maxPerDay - todayTotal));
  const chips = quickAdds(type.maxPerEntry);

  const add = async (value: number) => {
    setBusy(value);
    try {
      const response = await addEntry.mutateAsync({
        dayKey: today,
        value,
        source: 'manual',
        clientTime: nowIso(),
        // replay-safe: the queue may resend this exact tap after a timeout
        sessionId: uuidV4(),
      });
      toast(
        response.queued
          ? {
              title: 'Sıraya alındı',
              body: `+${formatNumber(value)} ${type.unitTr} · bağlantı gelince gönderilecek.`,
              kind: 'info',
            }
          : { title: `+${formatNumber(value)} ${type.unitTr}`, body: 'Yazıldı.', kind: 'success' }
      );
    } catch (error) {
      toast({ title: 'Giriş gitmedi', body: errorText(error, 'Kaydedilemedi.'), kind: 'danger' });
    } finally {
      setBusy(null);
    }
  };

  return (
    <View style={styles.actionBody}>
      <View style={styles.bigValueRow}>
        <Text variant="huge" numberOfLines={1} adjustsFontSizeToFit>
          {formatNumber(todayTotal)}
        </Text>
        <Text variant="small" muted style={styles.bigValueUnit}>
          {type.unitTr} · bugün
        </Text>
      </View>

      {detail.challenge.proofRequired ? (
        <Text variant="tiny" faint>
          Bu çelıncta kanıt fotoğrafı isteniyor. Hızlı ekleme yerine “+ Giriş” kullan.
        </Text>
      ) : (
        <View style={styles.chipRow}>
          {chips.map((value) => {
            const blocked = value > remaining + 1e-9;
            return (
              <Chip
                key={value}
                label={`+${formatNumber(value)}`}
                color={blocked ? Colors.textFaint : Colors.yellow}
                onPress={blocked || busy !== null ? undefined : () => void add(value)}
              />
            );
          })}
          {/* under a cent left prints as a full day ("100 km · bugün"), and the entry form says "tavan doldu" */}
          {remaining < 0.01 ? (
            <Text variant="tiny" faint>
              Günlük tavan doldu ({formatNumber(type.maxPerDay)} {type.unitTr}).
            </Text>
          ) : null}
        </View>
      )}

      <Button
        title="+ Giriş"
        size="lg"
        fullWidth
        disabled={busy !== null}
        onPress={() => openEntryModal(id, today)}
      />
      <Text variant="tiny" faint>
        Tek girişte en fazla {formatNumber(type.maxPerEntry)} {type.unitTr}, günde {formatNumber(type.maxPerDay)}{' '}
        {type.unitTr}.
      </Text>
    </View>
  );
}

/* manual_lower_is_better ------------------------------------------------- */

/** In place of "Bugünkü değeri gir / düzelt" once friends threw today's number out. */
const THROWN_OUT_TODAY = 'Bugüne artık elle değer girilmez.';

/**
 * Screen time is the one number the phone may or may not be able to give us.
 * Android with usage access: the phone reads it, the manual button disappears
 * (the server refuses to let a typed value replace a device reading anyway).
 * iPhone / Expo Go / no permission: the honest fallback, a typed value with a
 * screenshot, plus the one-tap permission request where that is the blocker.
 */
function LowerAction({ id, detail, type, level, today, dayKeys, tz }: TodayCardProps) {
  const api = useApi();
  const toast = useToast();
  const queryClient = useQueryClient();
  const refreshMe = useAuth((s) => s.refreshMe);
  const [availability, setAvailability] = useState<ScreenTimeAvailability | null>(null);
  const [deviceMinutes, setDeviceMinutes] = useState<number | null>(null);
  const [syncing, setSyncing] = useState(false);
  const deviceFed = type.deviceMetric === 'screen_time';

  // Read on mount and every time the app comes back — the user may just have
  // flipped the usage-access switch in system settings.
  useEffect(() => {
    if (!deviceFed) return;
    let alive = true;
    const read = async () => {
      try {
        const next = await getScreenTimeAvailability();
        if (!alive) return;
        setAvailability(next);
        const value = next.available ? await getTodayScreenMinutes() : null;
        if (alive) setDeviceMinutes(value);
      } catch {
        if (alive) setAvailability({ available: false, reason: 'error' });
      }
    };
    void read();
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') void read();
    });
    return () => {
      alive = false;
      sub.remove();
    };
  }, [deviceFed]);

  const entry = detail.myEntries.find((e) => e.dayKey === today);
  const deviceOn = deviceFed && availability?.available === true;
  const needsPermission = deviceFed && availability?.available === false && availability.reason === 'permission';
  const locked = entry?.source === 'usage_stats';
  // Friends upheld an itiraz on today's number: it counts for nothing, the day
  // takes the penalty, and the server keeps the row out whatever is typed over
  // it. So the number is not shown as today's, and no "düzelt" is offered.
  const thrownOut = entry?.status === 'rejected';
  const kept = thrownOut ? null : (entry?.value ?? null);
  const shown = deviceOn ? (deviceMinutes ?? kept) : kept;
  const penalty = formatNumber(type.missingDayPenalty ?? type.maxPerDay);
  // The server averages the days that are over and leaves today for tomorrow;
  // on day one there is no such day, so today counts with what it has, or at
  // the penalty while nothing came in (services/challenges rankAccepted).
  const firstDay = !dayKeys.some((key) => key < today);
  // a sliver of a day the server does not score here (`myDays`, another zone than the creator's)
  const todayScored = dayKeys.length === 0 || dayKeys.includes(today);
  // a last day the end cuts: nothing goes in after the end, "gün bitince" included
  const cutAt = cutShortOn(detail.challenge.endsAt, today, tz);

  const sync = async () => {
    setSyncing(true);
    try {
      const result = await syncScreenTimeNow({ client: api, queryClient, refreshMe });
      if (result.days === 0) {
        toast({ title: 'Telefon değer vermedi', body: 'Kullanım erişimi açık mı diye bir bak.', kind: 'info' });
        return;
      }
      // the number on this screen and the one just sent should agree from here on
      setDeviceMinutes(await getTodayScreenMinutes());
      toast({ title: 'Ekran süresi gitti', body: `${formatNumber(result.updated)} gün güncellendi.`, kind: 'success' });
    } catch (error) {
      toast({ title: 'Senkron olmadı', body: errorText(error, 'Ekran süresi gönderilemedi.'), kind: 'danger' });
    } finally {
      setSyncing(false);
    }
  };

  const askPermission = async () => {
    const opened = await requestScreenTimePermission();
    if (!opened) {
      toast({
        title: 'Ayarlar açılamadı',
        body: 'Ayarlar → Uygulamalar → Özel uygulama erişimi → Kullanım erişimi yolunu kendin dene.',
        kind: 'danger',
      });
    }
  };

  // A switch Android greys out as "Kısıtlanmış ayar" is unlocked from KOYDUM's
  // App info page; the effect above looks again when the user comes back.
  const openRestrictedSettings = async () => {
    if (!(await openAppSettings())) {
      toast({
        title: 'Ayarlar açılamadı',
        body: 'Ayarlar → Uygulamalar → KOYDUM yolundan kendin gir.',
        kind: 'danger',
      });
    }
  };

  return (
    <View style={styles.actionBody}>
      <View style={styles.bigValueRow}>
        <Text variant="huge" numberOfLines={1} adjustsFontSizeToFit>
          {shown === null ? '—' : formatNumber(shown)}
        </Text>
        <Text variant="small" muted style={styles.bigValueUnit}>
          {type.unitTr} · bugün
        </Text>
      </View>
      <Text variant="tiny" faint>
        Az olan kazanır. Girmediğin gün {penalty} {type.unitTr} sayılır;{' '}
        {!todayScored
          ? 'herkes aynı sayıda gün oynasın diye bugün sende sayılmıyor.'
          : thrownOut
            ? 'bugünkü değerini kankalar itirazla yaktı, bugün de öyle sayılır.'
            : firstDay
              ? `bugün ilk gün, değerin gelene kadar ${penalty} ${type.unitTr} görünürsün.`
              : cutAt
                ? `çelınc bugün bitiyor: bugünü saat ${formatTime(detail.challenge.endsAt, tz)} olmadan gir, sonra giremezsin.`
                : 'bugün ise gün bitince ortalamana katılır.'}
      </Text>

      {deviceOn ? (
        <>
          {entry && deviceMinutes !== null && deviceMinutes !== entry.value ? (
            <Text variant="tiny" faint>
              Telefon {formatNumber(deviceMinutes)} diyor, sunucuda {formatNumber(entry.value)} yazıyor. Senkronla.
            </Text>
          ) : null}
          <Button
            title="Senkronla"
            icon="🔄"
            size="lg"
            fullWidth
            loading={syncing}
            onPress={() => void sync()}
          />
          <Text variant="tiny" faint>
            📱 Ekran süren telefondan okunuyor, elle giriş yok. Uygulama her açılışta kendisi gönderir.
          </Text>
        </>
      ) : needsPermission ? (
        <>
          <Button
            title="Kullanım erişimi ver"
            icon="🔓"
            size="lg"
            fullWidth
            onPress={() => void askPermission()}
          />
          <Text variant="tiny" faint>
            Bir kere izin verirsen ekran süren telefondan okunur, ekran görüntüsüyle uğraşmazsın.
          </Text>
          {/* shown to everyone without access on that Android, not only after a
              return: whoever already went round in circles needs it most */}
          {usageAccessMayBeRestricted() ? (
            <UsageAccessHelp onOpenAccess={() => void askPermission()} onOpenInfo={() => void openRestrictedSettings()} />
          ) : null}
          {thrownOut ? (
            <Text variant="tiny" faint>
              {THROWN_OUT_TODAY}
            </Text>
          ) : (
            <Button
              title={entry ? 'Bugünkü değeri düzelt' : 'Şimdilik elle gir'}
              variant="ghost"
              size="sm"
              onPress={() => openEntryModal(id, today, true)}
            />
          )}
        </>
      ) : (
        <>
          {detail.challenge.proofRequired ? (
            <Text variant="tiny" color={Colors.yellow}>
              📸 {t('proof_needed', level)}
            </Text>
          ) : null}
          {thrownOut ? (
            <Text variant="tiny" faint>
              {THROWN_OUT_TODAY}
            </Text>
          ) : locked ? (
            <Text variant="tiny" faint>
              Bugünün değerini telefon okudu, elle değiştirilemez.
            </Text>
          ) : (
            <Button
              title={entry ? 'Bugünkü değeri düzelt' : 'Bugünkü değeri gir'}
              size="lg"
              fullWidth
              onPress={() => openEntryModal(id, today, true)}
            />
          )}
          {deviceFed && availability?.available === false ? (
            <Text variant="tiny" faint>
              {screenTimeReason(availability)}
            </Text>
          ) : null}
        </>
      )}
    </View>
  );
}

function screenTimeReason(availability: ScreenTimeAvailability): string {
  if (availability.available) return '';
  switch (availability.reason) {
    case 'ios':
      return 'iPhone ekran süresini hiçbir uygulamaya vermiyor, Apple kuralı. Ekran Süresi ekranındaki toplamı ekran görüntüsüyle giriyorsun.';
    case 'web':
      return 'Tarayıcıda ekran süresi okunamıyor.';
    case 'needs-native-module':
      return 'Bu sürüm ekran süresini okuyamıyor (Expo Go). Gerçek APK\'da telefondan otomatik gelir.';
    case 'error':
      return `Ekran süresi okunurken hata çıktı${availability.detail ? ` (${availability.detail})` : ''}.`;
    default:
      return '';
  }
}

const styles = StyleSheet.create({
  sectionLabel: { marginBottom: Spacing.md },
  // Two pills side by side, stretched to one height: centred, a label that
  // wraps ("İÇMEDİM / ✅") stood a line taller than its neighbour's.
  buttonRow: { flexDirection: 'row', gap: Spacing.sm },
  buttonStack: { gap: Spacing.sm },
  grow: { flex: 1 },
  actionBody: { gap: Spacing.md },
  bigValueRow: { flexDirection: 'row', alignItems: 'flex-end', gap: Spacing.sm },
  bigValueUnit: { marginBottom: 6 },
  chipRow: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: Spacing.sm },
  boolBlock: { gap: Spacing.sm },
  boolHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
});

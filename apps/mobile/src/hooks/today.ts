import { t, type ChallengeDetail, type ChallengeType, type Entry } from '@koydum/shared';
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { AppState } from 'react-native';

import { useToast } from '@/components/Toast';
import { useAddEntry } from '@/hooks/queries';
import { qk } from '@/lib/query';
import { pendingForChallenge } from '@/services/offlineQueue';
import { skipTodayCheckinReminder } from '@/services/reminders';
import { getScreenTimeAvailability } from '@/services/screenTime';
import { getStepAvailability } from '@/services/steps';
import { useAuth, useLevel } from '@/store/auth';
import { errorText } from '@/utils/errors';
import { formatNumber } from '@/utils/format';
import { uuidV4 } from '@/utils/ids';
import { byLevel } from '@/utils/levelCopy';
import { serverNow } from '@/utils/serverClock';
import type { ParkedEntry, PhoneCounts } from '@/utils/todayJob';

/**
 * What the home screen's today card and the çelınc page's first card share
 * besides the model (utils/todayJob): the clock, what waits in the offline
 * queue, what the phone counts by itself, and the three one-tap writes with
 * their words. One copy of each, so "Geldim" on home is the page's "Geldim".
 */

/**
 * The time, as state. A render may not read a clock (the compiler keeps what
 * a render returned), and "07.22, bugün yandı" has to turn up by itself: it
 * ticks twice a minute and whenever the app comes back to the front. It is
 * the SERVER's time as far as the last probe showed (utils/serverClock): the
 * server is who judges a check-in's minute and which day an entry is for.
 */
export function useNow(everyMs = 30_000): Date {
  const [now, setNow] = useState(() => serverNow());
  useEffect(() => {
    const tick = () => setNow(serverNow());
    const timer = setInterval(tick, everyMs);
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') tick();
    });
    return () => {
      clearInterval(timer);
      sub.remove();
    };
  }, [everyMs]);
  return now;
}

/**
 * This çelınc's entries still on the phone, waiting for a connection. Under
 * the detail's key, so whatever refreshes the detail (an entry written, a
 * queue that drained, a pull) reads the queue again too.
 */
export function useParkedEntries(id: string): readonly ParkedEntry[] {
  const token = useAuth((s) => s.token);
  const query = useQuery({
    queryKey: qk.parked(id),
    queryFn: async (): Promise<ParkedEntry[]> =>
      (await pendingForChallenge(id, token)).map((item) => ({
        dayKey: item.body.dayKey,
        value: item.body.value,
        source: item.body.source,
        clientTime: item.body.clientTime,
      })),
    // the queue is on the phone: always worth a fresh look, never worth keeping
    staleTime: 0,
    enabled: !!id,
  });
  return query.data ?? NOTHING_PARKED;
}

const NOTHING_PARKED: readonly ParkedEntry[] = [];

/**
 * Whether this phone counts steps and screen time by itself. Asked on mount
 * and again each time the app comes to the front: the answer changes in the
 * system's settings, not in the app. Both are null until the first answer.
 */
export function usePhoneCounts(): PhoneCounts {
  const [counts, setCounts] = useState<PhoneCounts>({ steps: null, screenTime: null });
  useEffect(() => {
    let alive = true;
    const ask = () => {
      void Promise.all([
        getStepAvailability().then(
          (a) => a.available,
          () => false
        ),
        getScreenTimeAvailability().then(
          (a) => a.available,
          () => false
        ),
      ]).then(([steps, screenTime]) => {
        if (alive) setCounts({ steps, screenTime });
      });
    };
    ask();
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') ask();
    });
    return () => {
      alive = false;
      sub.remove();
    };
  }, []);
  return counts;
}

/**
 * Puts the entry the server just answered with into the detail the screens
 * read, so the row says "done" in the same frame instead of after the refetch
 * the write sets off. `append` for the types whose entries add up; the others
 * keep one row a day.
 */
function rememberEntry(qc: QueryClient, id: string, entry: Entry, append: boolean): void {
  qc.setQueryData<ChallengeDetail>(qk.challenge(id), (detail) => {
    if (!detail) return detail;
    const others = detail.myEntries.filter((e) => e.id !== entry.id && (append || e.dayKey !== entry.dayKey));
    return { ...detail, myEntries: [...others, entry] };
  });
}

function nowIso(): string {
  return new Date().toISOString();
}

/* --------------------------------------------------------------- check-in */

/**
 * The toast's own, short: the card's copy is too long to take in from a toast
 * (its two lines once cut it before "kendiliğinden gider"), and on a 360x640
 * phone the card is below the button, out of view.
 */
export const CHECKIN_QUEUED_TOAST = 'Bağlantı gelince kendiliğinden gider. Emin olmak için Geldim’e tekrar bas.';

/** Under a check-in that waits on the phone: what will count, and what to do about it. */
export const CHECKIN_QUEUED =
  'Sunucuya ulaşamadım. Sunucu uyuyorsa bastığın saat sayılır, telefonun çekmiyorsa gittiği saat. Bağlantı gelince kendiliğinden gider; saat dolmadan emin olmak için Geldim’e tekrar bas.';

/**
 * "Geldim" for today. `tz` is the çelınc's zone (`useChallengeTimezone`), the
 * one its reminders are keyed by.
 */
export function useCheckin(id: string, tz: string) {
  const addEntry = useAddEntry(id);
  const qc = useQueryClient();
  const toast = useToast();
  const level = useLevel();

  const send = async (today: string): Promise<void> => {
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
        toast({ title: 'Check-in gitmedi, sırada', body: CHECKIN_QUEUED_TOAST, kind: 'danger' });
        return;
      }
      rememberEntry(qc, id, response.entry, false);
      // the server has it: the poke must not ring
      void skipTodayCheckinReminder(id, tz);
      const late = response.entry.late === true || response.entry.value <= 0;
      toast({
        title: late ? 'Geç kaldın' : 'Geldin!',
        body: t(late ? 'checkin_late' : 'checkin_ok', level),
        kind: late ? 'danger' : 'success',
      });
    } catch (error) {
      toast({ title: 'Check-in olmadı', body: errorText(error, 'Kaydedilemedi.'), kind: 'danger' });
    }
  };

  return { send, sending: addEntry.isPending };
}

/* ----------------------------------------------------------------- yes/no */

/**
 * A yes/no day's answer, today's or yesterday's. The server keeps one row a
 * day and takes it again, so the other button changes a wrong tap.
 */
export function useYesNo(id: string) {
  const addEntry = useAddEntry(id);
  const qc = useQueryClient();
  const toast = useToast();
  const level = useLevel();
  const [busy, setBusy] = useState<{ dayKey: string; value: 0 | 1 } | null>(null);

  const send = async (dayKey: string, value: 0 | 1): Promise<void> => {
    setBusy({ dayKey, value });
    try {
      const response = await addEntry.mutateAsync({ dayKey, value, source: 'manual', clientTime: nowIso() });
      if (response.queued || !response.entry) {
        // parked offline: the standings do not move until the queue drains
        toast({
          title: 'Sıraya alındı',
          body: 'Şu an sunucuya ulaşamadım. Bağlantı gelince gönderilecek.',
          kind: 'info',
        });
        return;
      }
      rememberEntry(qc, id, response.entry, false);
      // "yaptın" / "yapmadın" would read backwards in the don't-do-it types, so
      // the toast speaks of the day; after a 0 it says the other button still works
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
      setBusy(null);
    }
  };

  return { send, busy };
}

/* ---------------------------------------------------------------- counter */

/**
 * One tap on a counter ("+1" glass, "+5" push-ups): an entry of its own that
 * adds to the day. `quiet` leaves the success toast out, for a row that shows
 * the new total itself and is tapped several times in a row.
 */
export function useQuickAdd(id: string, type: Pick<ChallengeType, 'unitTr'>, options: { quiet?: boolean } = {}) {
  const addEntry = useAddEntry(id, { append: true });
  const qc = useQueryClient();
  const toast = useToast();
  const [busy, setBusy] = useState<number | null>(null);
  const { quiet = false } = options;

  const add = async (today: string, value: number): Promise<void> => {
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
      if (response.queued || !response.entry) {
        toast({
          title: 'Sıraya alındı',
          body: `+${formatNumber(value)} ${type.unitTr} · bağlantı gelince gönderilecek.`,
          kind: 'info',
        });
        return;
      }
      rememberEntry(qc, id, response.entry, true);
      if (!quiet) toast({ title: `+${formatNumber(value)} ${type.unitTr}`, body: 'Yazıldı.', kind: 'success' });
    } catch (error) {
      toast({ title: 'Giriş gitmedi', body: errorText(error, 'Kaydedilemedi.'), kind: 'danger' });
    } finally {
      setBusy(null);
    }
  };

  return { add, busy };
}

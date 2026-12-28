import { getChallengeType, type ChallengeType, type Entry } from '@koydum/shared';

import {
  checkinToday,
  countToday,
  focusToday,
  isManualToday,
  isOwedToday,
  jobKind,
  nextCheckinDay,
  quickAdds,
  todayJob,
  typedToday,
  yesNoDay,
  dayContextOf,
  type DayContext,
  type ParkedEntry,
  type PhoneCounts,
} from '@/utils/todayJob';

const TZ = 'Europe/Istanbul';
const TODAY = '2026-06-10';

function typeOf(key: string): ChallengeType {
  const type = getChallengeType(key);
  if (!type) throw new Error(`no such type: ${key}`);
  return type;
}

/** An instant on `TODAY` at `hhmm` Istanbul time (UTC+3 all year). */
function at(hhmm: string, dayKey: string = TODAY): Date {
  return new Date(`${dayKey}T${hhmm}:00+03:00`);
}

function entry(overrides: Partial<Entry> = {}): Entry {
  return {
    id: 'e1',
    challengeId: 'c1',
    userId: 'me',
    dayKey: TODAY,
    value: 1,
    source: 'manual',
    note: null,
    proofUrl: null,
    status: 'ok',
    createdAt: at('06:30').toISOString(),
    ...overrides,
  };
}

function ctx(typeKey: string, overrides: Partial<DayContext> = {}): DayContext {
  return {
    challenge: { endsAt: '2026-06-12T20:59:59.999Z', deadlineTime: null, proofRequired: false },
    type: typeOf(typeKey),
    myEntries: [],
    today: TODAY,
    dayKeys: ['2026-06-08', '2026-06-09', '2026-06-10', '2026-06-11', '2026-06-12'],
    tz: TZ,
    now: at('06:30'),
    ...overrides,
  };
}

const PHONE: PhoneCounts = { steps: true, screenTime: true };

describe('jobKind', () => {
  it('reads what each kind of çelınc wants from the hands', () => {
    expect(jobKind(typeOf('sekersiz_gun'), PHONE)).toBe('yesno');
    expect(jobKind(typeOf('su_bardak'), PHONE)).toBe('count');
    expect(jobKind(typeOf('erken_kus'), PHONE)).toBe('checkin');
    expect(jobKind(typeOf('odak_seansi'), PHONE)).toBe('focus');
    expect(jobKind(typeOf('adim_yarisi'), PHONE)).toBe('phone');
    expect(jobKind(typeOf('ekran_suresi_beyani'), PHONE)).toBe('phone');
  });

  it('asks for a typed number where the phone cannot count', () => {
    expect(jobKind(typeOf('adim_yarisi'), { steps: false, screenTime: true })).toBe('typed');
    expect(jobKind(typeOf('ekran_suresi_beyani'), { steps: true, screenTime: false })).toBe('typed');
  });

  it('treats a phone it has not asked yet as one that counts', () => {
    expect(jobKind(typeOf('adim_yarisi'), { steps: null, screenTime: null })).toBe('phone');
    expect(jobKind(typeOf('ekran_suresi_beyani'), { steps: null, screenTime: null })).toBe('phone');
  });
});

describe('checkinToday', () => {
  // erken_kus: window opens 04:00, deadline 07:00
  it('is open between the window and the deadline', () => {
    expect(checkinToday(ctx('erken_kus', { now: at('06:30') }))).toEqual({ state: 'open', deadline: '07:00', cutAt: null });
  });

  it('counts the deadline minute itself, as the server does', () => {
    expect(checkinToday(ctx('erken_kus', { now: at('07:00') })).state).toBe('open');
    expect(checkinToday(ctx('erken_kus', { now: at('07:01') })).state).toBe('missed');
  });

  it('is early before the type’s hours open, and open from that minute', () => {
    expect(checkinToday(ctx('erken_kus', { now: at('03:59') }))).toEqual({ state: 'early', opens: '04:00', deadline: '07:00' });
    expect(checkinToday(ctx('erken_kus', { now: at('04:00') })).state).toBe('open');
  });

  it('is missed once the hour has passed: nothing left to press', () => {
    expect(checkinToday(ctx('erken_kus', { now: at('07:22') }))).toEqual({ state: 'missed', deadline: '07:00' });
  });

  it('uses the çelınc’s own hour when it has one', () => {
    const own = { endsAt: '2026-06-12T20:59:59.999Z', deadlineTime: '06:15', proofRequired: false };
    expect(checkinToday(ctx('erken_kus', { challenge: own, now: at('06:10') })).state).toBe('open');
    expect(checkinToday(ctx('erken_kus', { challenge: own, now: at('06:30') }))).toEqual({ state: 'missed', deadline: '06:15' });
  });

  it('is done for a check-in on time', () => {
    const mine = entry({ value: 1 });
    expect(checkinToday(ctx('erken_kus', { myEntries: [mine], now: at('09:00') }))).toEqual({ state: 'done', entry: mine });
  });

  // the page used to say "Bugün geldin ✅" over "Geç kaldın" here
  it('is late, and only late, for a check-in after the hour', () => {
    const flagged = entry({ value: 0, late: true });
    expect(checkinToday(ctx('erken_kus', { myEntries: [flagged], now: at('07:30') })).state).toBe('late');
    // an older server left the flag out: a check-in worth nothing is a late one
    const unflagged = entry({ value: 0 });
    expect(checkinToday(ctx('erken_kus', { myEntries: [unflagged], now: at('07:30') })).state).toBe('late');
  });

  it('still counts a check-in friends are disputing, until they uphold it', () => {
    const disputed = entry({ value: 1, status: 'disputed' });
    expect(checkinToday(ctx('erken_kus', { myEntries: [disputed] })).state).toBe('done');
  });

  it('is rejected when friends upheld an itiraz, whatever it was worth', () => {
    const thrown = entry({ value: 1, status: 'rejected' });
    expect(checkinToday(ctx('erken_kus', { myEntries: [thrown] })).state).toBe('rejected');
  });

  it('says which side of the reader’s days today is on', () => {
    expect(checkinToday(ctx('erken_kus', { dayKeys: ['2026-06-11', '2026-06-12'] }))).toEqual({ state: 'outside', side: 'before' });
    expect(checkinToday(ctx('erken_kus', { dayKeys: ['2026-06-08', '2026-06-09'] }))).toEqual({ state: 'outside', side: 'after' });
  });

  it('takes every day as the reader’s when the days are unknown', () => {
    expect(checkinToday(ctx('erken_kus', { dayKeys: [] })).state).toBe('open');
  });

  it('is missed once the çelınc itself has ended before tonight’s deadline', () => {
    // erken_yat (19:00–23:00) whose end falls at 20:59 on the reader's last evening
    const cut = { endsAt: at('20:59').toISOString(), deadlineTime: null, proofRequired: false };
    const before = checkinToday(ctx('erken_yat', { challenge: cut, now: at('20:30') }));
    expect(before.state).toBe('open');
    expect(before.state === 'open' ? before.cutAt?.toISOString() : null).toBe(at('20:59').toISOString());
    expect(checkinToday(ctx('erken_yat', { challenge: cut, now: at('22:30') })).state).toBe('missed');
  });

  it('looks only at today’s entry', () => {
    const yesterday = entry({ dayKey: '2026-06-09' });
    expect(checkinToday(ctx('erken_kus', { myEntries: [yesterday] })).state).toBe('open');
  });
});

describe('nextCheckinDay', () => {
  it('is tomorrow while the çelınc still has one for the reader', () => {
    expect(nextCheckinDay(ctx('erken_kus'))).toBe('2026-06-11');
  });

  it('is nothing on the last day', () => {
    expect(nextCheckinDay(ctx('erken_kus', { today: '2026-06-12' }))).toBeNull();
  });

  it('falls back to the çelınc’s end when the days are unknown', () => {
    expect(nextCheckinDay(ctx('erken_kus', { dayKeys: [] }))).toBe('2026-06-11');
    expect(nextCheckinDay(ctx('erken_kus', { dayKeys: [], today: '2026-06-12' }))).toBeNull();
  });
});

describe('yesNoDay', () => {
  it('is open until answered', () => {
    expect(yesNoDay(ctx('sekersiz_gun'))).toEqual({ state: 'open' });
  });

  it('reads the day that counts as yes, whatever the type calls it', () => {
    const kept = entry({ value: 1 });
    const broken = entry({ value: 0 });
    expect(yesNoDay(ctx('sekersiz_gun', { myEntries: [kept] }))).toEqual({ state: 'yes', queued: false });
    expect(yesNoDay(ctx('sekersiz_gun', { myEntries: [broken] }))).toEqual({ state: 'no', queued: false });
  });

  it('is closed by an upheld itiraz', () => {
    expect(yesNoDay(ctx('sekersiz_gun', { myEntries: [entry({ status: 'rejected' })] })).state).toBe('rejected');
  });

  it('answers for another day too', () => {
    const y = entry({ dayKey: '2026-06-09', value: 0 });
    expect(yesNoDay(ctx('sekersiz_gun', { myEntries: [y] }), '2026-06-09').state).toBe('no');
    expect(yesNoDay(ctx('sekersiz_gun', { myEntries: [y] })).state).toBe('open');
  });

  it('is outside on a day the server does not score the reader on', () => {
    expect(yesNoDay(ctx('sekersiz_gun', { dayKeys: ['2026-06-11'] }))).toEqual({ state: 'outside', side: 'before' });
    expect(yesNoDay(ctx('sekersiz_gun', { dayKeys: ['2026-06-09'] }))).toEqual({ state: 'outside', side: 'after' });
  });
});

describe('countToday', () => {
  it('adds up today without what friends threw out', () => {
    const entries = [
      entry({ id: 'a', value: 2 }),
      entry({ id: 'b', value: 3 }),
      entry({ id: 'c', value: 4, status: 'rejected' }),
      entry({ id: 'd', value: 9, dayKey: '2026-06-09' }),
    ];
    const day = countToday(ctx('su_bardak', { myEntries: entries }));
    expect(day.total).toBe(5);
    expect(day.remaining).toBe(25); // su_bardak: 30 a day
    expect(day.step).toBe(1);
    expect(day.full).toBe(false);
    expect(day.queued).toBe(0);
  });

  it('has no tap once the day’s cap is reached', () => {
    const day = countToday(ctx('su_bardak', { myEntries: [entry({ value: 10 }), entry({ id: 'b', value: 10 }), entry({ id: 'c', value: 10 })] }));
    expect(day.full).toBe(true);
    expect(day.step).toBeNull();
  });

  it('has no tap where every entry wants a photo', () => {
    const proof = { endsAt: '2026-06-12T20:59:59.999Z', deadlineTime: null, proofRequired: true };
    const day = countToday(ctx('sinav_sayisi', { challenge: proof }));
    expect(day.step).toBeNull();
    expect(day.full).toBe(false);
  });

  it('scales the tap with the type', () => {
    expect(quickAdds(10)).toEqual([1, 5, 10]);
    expect(quickAdds(150)).toEqual([5, 10, 25]);
    expect(quickAdds(1440)).toEqual([10, 25, 50]);
    expect(quickAdds(3)).toEqual([1]);
    // şınav: at most 150 a go, so one tap is five
    const open = { endsAt: '2026-06-12T20:59:59.999Z', deadlineTime: null, proofRequired: false };
    expect(countToday(ctx('sinav_sayisi', { challenge: open })).step).toBe(5);
  });

  it('does not let float noise close the day early', () => {
    // 100 km a day: 14,4 + 59,7 + 15,9 leaves exactly 10
    const entries = [entry({ id: 'a', value: 14.4 }), entry({ id: 'b', value: 59.7 }), entry({ id: 'c', value: 15.9 })];
    const day = countToday(ctx('kosu_km', { myEntries: entries }));
    expect(day.total).toBe(90);
    expect(day.remaining).toBe(10);
  });
});

describe('typedToday and focusToday', () => {
  it('is open until today’s number is in', () => {
    expect(typedToday(ctx('ekran_suresi_beyani'))).toEqual({ state: 'open' });
    const typed = entry({ value: 240 });
    expect(typedToday(ctx('ekran_suresi_beyani', { myEntries: [typed] }))).toEqual({ state: 'done', entry: typed });
  });

  it('is closed once friends threw the number out', () => {
    expect(typedToday(ctx('ekran_suresi_beyani', { myEntries: [entry({ status: 'rejected' })] })).state).toBe('rejected');
  });

  it('cuts a screen-time day to the reader’s days, and leaves a step day alone', () => {
    expect(typedToday(ctx('ekran_suresi_beyani', { dayKeys: ['2026-06-11'] })).state).toBe('outside');
    expect(typedToday(ctx('adim_yarisi', { dayKeys: ['2026-06-11'] })).state).toBe('open');
  });

  it('adds up today’s focus minutes', () => {
    const entries = [entry({ id: 'a', value: 25 }), entry({ id: 'b', value: 50 }), entry({ id: 'c', value: 30, status: 'rejected' })];
    expect(focusToday(ctx('odak_seansi', { myEntries: entries }))).toEqual({ minutes: 75, queued: 0 });
    expect(focusToday(ctx('odak_seansi'))).toEqual({ minutes: 0, queued: 0 });
  });
});

describe('what is owed today', () => {
  const job = (typeKey: string, overrides: Partial<DayContext> = {}, phone: PhoneCounts = PHONE) => todayJob(ctx(typeKey, overrides), phone);

  it('counts an unanswered day, and stops once it is answered', () => {
    expect(isOwedToday(job('sekersiz_gun'))).toBe(true);
    expect(isOwedToday(job('sekersiz_gun', { myEntries: [entry({ value: 0 })] }))).toBe(false);
    expect(isOwedToday(job('sekersiz_gun', { myEntries: [entry({ status: 'rejected' })] }))).toBe(false);
  });

  it('counts a counter until its first entry of the day', () => {
    expect(isOwedToday(job('su_bardak'))).toBe(true);
    expect(isOwedToday(job('su_bardak', { myEntries: [entry({ value: 1 })] }))).toBe(false);
  });

  it('counts a check-in that can still be made, also before its hours open', () => {
    expect(isOwedToday(job('erken_kus', { now: at('06:30') }))).toBe(true);
    expect(isOwedToday(job('erken_kus', { now: at('02:00') }))).toBe(true);
    expect(isOwedToday(job('erken_kus', { now: at('07:22') }))).toBe(false);
    expect(isOwedToday(job('erken_kus', { myEntries: [entry()], now: at('06:40') }))).toBe(false);
  });

  it('never counts what the phone does by itself', () => {
    expect(isOwedToday(job('adim_yarisi'))).toBe(false);
    expect(isManualToday(job('adim_yarisi'))).toBe(false);
    // the same çelınc on a phone that cannot count is typed, and owed
    const typed = job('adim_yarisi', {}, { steps: false, screenTime: true });
    expect(isOwedToday(typed)).toBe(true);
    expect(isManualToday(typed)).toBe(true);
  });

  it('counts a focus day with no session yet', () => {
    expect(isOwedToday(job('odak_seansi'))).toBe(true);
    expect(isOwedToday(job('odak_seansi', { myEntries: [entry({ value: 25 })] }))).toBe(false);
  });

  it('keeps a day that is not the reader’s out of the card altogether', () => {
    const before = job('sekersiz_gun', { dayKeys: ['2026-06-11'] });
    expect(isManualToday(before)).toBe(false);
    expect(isOwedToday(before)).toBe(false);
    const checkin = job('erken_kus', { dayKeys: ['2026-06-09'] });
    expect(isManualToday(checkin)).toBe(false);
    expect(isOwedToday(checkin)).toBe(false);
  });

  it('keeps a finished manual day in the card, as done', () => {
    expect(isManualToday(job('sekersiz_gun', { myEntries: [entry()] }))).toBe(true);
    expect(isManualToday(job('erken_kus', { now: at('07:22') }))).toBe(true);
    expect(isManualToday(job('su_bardak', { myEntries: [entry({ value: 30 })] }))).toBe(true);
  });
});

describe('what waits on the phone for a connection', () => {
  const parked = (overrides: Partial<ParkedEntry> = {}): ParkedEntry => ({
    dayKey: TODAY,
    value: 1,
    source: 'manual',
    clientTime: at('06:50').toISOString(),
    ...overrides,
  });

  // "Bugün yandı" over a "Geldim" pressed at 06:50 that a sleeping server will still count
  it('keeps a parked check-in from reading as missed after the hour', () => {
    const waiting = parked({ source: 'checkin' });
    expect(checkinToday(ctx('erken_kus', { parked: [waiting], now: at('07:22') }))).toEqual({
      state: 'queued',
      clientTime: waiting.clientTime,
      deadline: '07:00',
    });
  });

  it('gives way to the server’s own answer once the check-in is in', () => {
    const waiting = parked({ source: 'checkin' });
    expect(checkinToday(ctx('erken_kus', { parked: [waiting], myEntries: [entry()] })).state).toBe('done');
  });

  it('ignores what is parked for another day or is not a check-in', () => {
    expect(checkinToday(ctx('erken_kus', { parked: [parked({ source: 'checkin', dayKey: '2026-06-09' })] })).state).toBe('open');
    expect(checkinToday(ctx('erken_kus', { parked: [parked({ source: 'manual' })] })).state).toBe('open');
  });

  it('shows the answer just tapped over the one the server still has', () => {
    const server = entry({ value: 1 });
    expect(yesNoDay(ctx('sekersiz_gun', { myEntries: [server], parked: [parked({ value: 0 })] }))).toEqual({ state: 'no', queued: true });
    // two taps with no connection: the last one stands
    expect(yesNoDay(ctx('sekersiz_gun', { parked: [parked({ value: 0 }), parked({ value: 1 })] }))).toEqual({ state: 'yes', queued: true });
  });

  it('leaves a day friends threw out closed, whatever is parked', () => {
    const thrown = entry({ status: 'rejected' });
    expect(yesNoDay(ctx('sekersiz_gun', { myEntries: [thrown], parked: [parked()] })).state).toBe('rejected');
  });

  it('takes parked glasses off what is left of the day', () => {
    const day = countToday(ctx('su_bardak', { myEntries: [entry({ value: 20 })], parked: [parked({ value: 5 }), parked({ value: 5 })] }));
    expect(day.total).toBe(20);
    expect(day.queued).toBe(10);
    expect(day.remaining).toBe(0);
    expect(day.full).toBe(true);
    expect(day.step).toBeNull();
  });

  it('shows a parked number and parked minutes as waiting', () => {
    expect(typedToday(ctx('ekran_suresi_beyani', { parked: [parked({ value: 180 })] }))).toEqual({ state: 'queued', value: 180 });
    expect(focusToday(ctx('odak_seansi', { parked: [parked({ value: 25, source: 'focus' })] }))).toEqual({ minutes: 0, queued: 25 });
  });

  it('does not count a parked entry as still owed', () => {
    const job = (typeKey: string, overrides: Partial<DayContext>) => todayJob(ctx(typeKey, overrides), PHONE);
    expect(isOwedToday(job('erken_kus', { parked: [parked({ source: 'checkin' })] }))).toBe(false);
    expect(isOwedToday(job('sekersiz_gun', { parked: [parked()] }))).toBe(false);
    expect(isOwedToday(job('su_bardak', { parked: [parked()] }))).toBe(false);
    expect(isOwedToday(job('odak_seansi', { parked: [parked({ value: 25, source: 'focus' })] }))).toBe(false);
  });
});

describe('dayContextOf', () => {
  const summary = {
    challenge: {
      startsAt: '2026-06-08T06:00:00.000Z',
      endsAt: '2026-06-12T20:59:59.999Z',
      deadlineTime: null,
      proofRequired: false,
    } as DayContext['challenge'] & { startsAt: string },
    myEntries: [] as Entry[],
  };

  it('counts the days and today in the çelınc’s zone', () => {
    const context = dayContextOf(summary as never, typeOf('erken_kus'), TZ, at('06:30'));
    expect(context.today).toBe(TODAY);
    expect(context.dayKeys).toEqual(['2026-06-08', '2026-06-09', '2026-06-10', '2026-06-11', '2026-06-12']);
  });

  it('cuts the days to the ones the server scores the reader on', () => {
    const cut = { ...summary, myDays: { first: '2026-06-09', last: '2026-06-11' } };
    const context = dayContextOf(cut as never, typeOf('erken_kus'), TZ, at('06:30'));
    expect(context.dayKeys).toEqual(['2026-06-09', '2026-06-10', '2026-06-11']);
  });

  it('turns the day at the zone’s midnight, not the phone’s', () => {
    // 23:30 in Istanbul is still the 10th there and already the 11th in Tokyo
    expect(dayContextOf(summary as never, typeOf('erken_kus'), 'Asia/Tokyo', at('23:30')).today).toBe('2026-06-11');
    expect(dayContextOf(summary as never, typeOf('erken_kus'), TZ, at('23:30')).today).toBe(TODAY);
  });
});


import type { ParticipantView } from '@koydum/shared';

import { daysLeftLabel, shareOfLeader, standingOf } from '@/utils/standing';

function player(id: string, name: string, score: number, rank: number, status: ParticipantView['status'] = 'accepted'): ParticipantView {
  return {
    user: { id, username: id, displayName: name, avatarEmoji: '🔥', createdAt: '2026-01-01T00:00:00.000Z' },
    status,
    score,
    days: 0,
    rank,
    lastEntryAt: null,
    isWinner: false,
  };
}

describe('standingOf', () => {
  it('names whoever is ahead, then the reader, then the place', () => {
    const list = [player('k', 'Kaan', 40890, 1), player('me', 'Deniz', 20580, 2)];
    const standing = standingOf(list, 'me');
    expect(standing?.text).toBe('Kaan 40.890, sen 20.580. İkincisin.');
    expect(standing?.leading).toBe(false);
    expect(standing?.tied).toBe(false);
  });

  it('names the closest one behind when the reader leads', () => {
    const list = [player('me', 'Deniz', 9000, 1), player('s', 'Serkan', 7200, 2), player('e', 'Emre', 100, 3)];
    const standing = standingOf(list, 'me');
    expect(standing?.text).toBe('Sen 9.000, Serkan 7.200. Öndesin.');
    expect(standing?.leading).toBe(true);
  });

  it('counts places past the second', () => {
    const list = [
      player('a', 'Kaan', 50, 1),
      player('b', 'Serkan', 40, 2),
      player('me', 'Deniz', 30, 3),
      player('d', 'Tolga', 20, 4),
    ];
    expect(standingOf(list, 'me')?.text).toBe('Kaan 50, sen 30. Üçüncüsün.');
  });

  it('calls the last of three or more the last', () => {
    const list = [player('a', 'Kaan', 50, 1), player('b', 'Serkan', 40, 2), player('me', 'Deniz', 3, 3)];
    expect(standingOf(list, 'me')?.place).toBe('Sonuncusun.');
  });

  it('does not call a shared last place the last', () => {
    const list = [player('a', 'Kaan', 50, 1), player('b', 'Serkan', 3, 2), player('me', 'Deniz', 3, 2)];
    expect(standingOf(list, 'me')?.place).toBe('İkincisin.');
  });

  it('writes a place past the tenth as a number', () => {
    const list = [player('a', 'Kaan', 99, 1), ...Array.from({ length: 10 }, (_, i) => player(`p${i}`, `P${i}`, 90 - i, i + 2)), player('me', 'Deniz', 1, 12), player('z', 'Tolga', 0, 13)];
    expect(standingOf(list, 'me')?.place).toBe('12. sıradasın.');
  });

  it('is a tie when the reader shares the first place', () => {
    const list = [player('me', 'Deniz', 12000, 1), player('k', 'Kaan', 12000, 1), player('e', 'Emre', 500, 3)];
    const standing = standingOf(list, 'me');
    expect(standing?.text).toBe('Sen 12.000, Kaan 12.000. Başa baş.');
    expect(standing?.tied).toBe(true);
    expect(standing?.leading).toBe(false);
  });

  it('does not call equal zeros a race', () => {
    const list = [player('me', 'Deniz', 0, 1), player('k', 'Kaan', 0, 1)];
    expect(standingOf(list, 'me')?.text).toBe('Daha kimse başlamadı.');
  });

  it('says so while no rival has said yes', () => {
    const list = [player('me', 'Deniz', 4, 1), player('k', 'Kaan', 0, 2, 'invited')];
    expect(standingOf(list, 'me')?.text).toBe('Rakip daha gelmedi.');
  });

  it('has nothing to say for somebody who is not playing', () => {
    const list = [player('k', 'Kaan', 4, 1), player('me', 'Deniz', 0, 2, 'invited')];
    expect(standingOf(list, 'me')).toBeNull();
    expect(standingOf(list, undefined)).toBeNull();
  });

  it('leaves a name exactly as it is', () => {
    const list = [player('k', 'Emre Can 🔥', 2.5, 1), player('me', 'Deniz', 1.25, 2)];
    expect(standingOf(list, 'me')?.numbers).toBe('Emre Can 🔥 2,5, sen 1,25.');
  });
});

describe('shareOfLeader', () => {
  it('is the reader’s part of the best number', () => {
    expect(shareOfLeader([player('k', 'Kaan', 40000, 1), player('me', 'Deniz', 20000, 2)], 'me')).toBe(0.5);
  });

  it('is full for the one in front', () => {
    expect(shareOfLeader([player('me', 'Deniz', 40000, 1), player('k', 'Kaan', 20000, 2)], 'me')).toBe(1);
  });

  it('is nothing without a rival or a number', () => {
    expect(shareOfLeader([player('me', 'Deniz', 40000, 1)], 'me')).toBeNull();
    expect(shareOfLeader([player('me', 'Deniz', 0, 1), player('k', 'Kaan', 0, 1)], 'me')).toBeNull();
    expect(shareOfLeader([player('k', 'Kaan', 5, 1)], 'me')).toBeNull();
  });
});

describe('daysLeftLabel', () => {
  const TZ = 'Europe/Istanbul';
  // the end is the last millisecond of 12 June in Istanbul
  const END = '2026-06-12T20:59:59.999Z';

  it('counts the days to the last one', () => {
    expect(daysLeftLabel(END, '2026-06-07', TZ)).toBe('5 gün kaldı');
    expect(daysLeftLabel(END, '2026-06-11', TZ)).toBe('Yarın bitiyor');
    expect(daysLeftLabel(END, '2026-06-12', TZ)).toBe('Son gün');
  });

  it('is empty once the last day has passed, or without a readable end', () => {
    expect(daysLeftLabel(END, '2026-06-13', TZ)).toBe('');
    expect(daysLeftLabel('yarın', '2026-06-10', TZ)).toBe('');
  });
});

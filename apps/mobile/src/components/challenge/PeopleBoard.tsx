import type { ChallengeDetail, ChallengeType, VulgarityLevel } from '@koydum/shared';
import type { ViewStyle } from 'react-native';

import { Standings } from '@/components/Standings';

export interface PeopleBoardProps {
  /** the çelınc as the screen read it: the players, their days (`dayGrid`) and, on an older server, the feed */
  detail: ChallengeDetail;
  type: ChallengeType | undefined;
  meId?: string | null;
  /** the çelınc is over */
  finished?: boolean;
  /** nobody can answer an invite any more without a result (a cancelled çelınc); `finished` implies it */
  closed?: boolean;
  /** makes every row but the reader's a way to that person's profile */
  onPressUser?: (userId: string) => void;
  /** set while the çelınc runs: a rival whose phone went quiet gets a line saying so */
  freshness?: { now: number; level: VulgarityLevel };
  /** the reader's zone: a player counted in another one gets its city under the name */
  zone?: string;
  style?: ViewStyle;
}

/**
 * The people of a çelınc, one row each: who is where. On a çelınc scored by
 * days the row carries the days themselves.
 */
export function PeopleBoard({ detail, type, meId, finished, closed, onPressUser, freshness, zone, style }: PeopleBoardProps) {
  return (
    <Standings
      participants={detail.participants}
      type={type}
      meId={meId}
      finished={finished}
      closed={closed}
      onPressUser={onPressUser}
      freshness={freshness}
      zone={zone}
      style={style}
    />
  );
}

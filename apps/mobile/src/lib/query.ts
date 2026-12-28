import { QueryClient } from '@tanstack/react-query';

import { ApiError } from '@/lib/api';

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 20_000,
      gcTime: 5 * 60_000,
      retry: (failureCount, error) => {
        // never retry a rejected token or a validation error
        if (error instanceof ApiError && error.status >= 400 && error.status < 500) return false;
        return failureCount < 2;
      },
      refetchOnWindowFocus: false,
    },
    mutations: { retry: 0 },
  },
});

export const qk = {
  me: ['me'] as const,
  catalog: ['catalog'] as const,
  challenges: (status?: string) => ['challenges', status ?? 'all'] as const,
  challenge: (id: string) => ['challenge', id] as const,
  // under the detail's key: whatever refetches the detail reloads these pages too
  challengeFeed: (id: string) => ['challenge', id, 'feed'] as const,
  // the same way: this çelınc's entries still in the offline queue (hooks/today.ts)
  parked: (id: string) => ['challenge', id, 'parked'] as const,
  results: (id: string) => ['results', id] as const,
  friends: ['friends'] as const,
  blocked: ['blocked'] as const,
  inbox: ['inbox'] as const,
  unread: ['unread'] as const,
  leaderboard: ['leaderboard'] as const,
  profile: (id: string) => ['profile', id] as const,
  search: (q: string) => ['search', q] as const,
  health: ['health'] as const,
  // the check-in copies on the phone (services/savedDetails), read only by a home with no list
  savedDetails: (ownerId: string) => ['savedDetails', ownerId] as const,
};

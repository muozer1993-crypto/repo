import { useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';

import { useAuth } from '@/store/auth';
import { noteServerTime } from '@/utils/serverClock';

/**
 * Is the KOYDUM server reachable right now?
 *
 * There is no NetInfo dependency here on purpose: what matters to the user is
 * not "is there Wi-Fi" but "can this phone talk to my friends' server", which
 * is exactly what a /health probe answers. We only declare the app offline
 * after two consecutive failures so a single dropped packet does not flash a
 * banner at the user.
 */

const HEALTHY_INTERVAL_MS = 60_000;
const UNHEALTHY_INTERVAL_MS = 8_000;
const FAILURES_BEFORE_OFFLINE = 2;
/**
 * A lift ride or a dropped Wi-Fi is over well before this. A laptop that went
 * to sleep, or a tunnel restarted under a new address, is not: past this point
 * the banner stops saying "wait" and says the address may have moved.
 */
const LONG_OFFLINE_MS = 2 * 60_000;

export interface ConnectionState {
  online: boolean;
  /** null until the first probe finishes */
  checked: boolean;
  lastOkAt: number | null;
  /** unreachable for LONG_OFFLINE_MS in a row */
  longOffline: boolean;
  /**
   * The last failed probe was answered by something (a tunnel whose PC sleeps,
   * a router): the phone does have a connection, so it is not the one to blame.
   */
  answered: boolean;
  retry: () => void;
}

export function useConnection(): ConnectionState {
  const serverUrl = useAuth((s) => s.serverUrl);
  const token = useAuth((s) => s.token);
  const [online, setOnline] = useState(true);
  const [checked, setChecked] = useState(false);
  const [lastOkAt, setLastOkAt] = useState<number | null>(null);
  const [longOffline, setLongOffline] = useState(false);
  const [answered, setAnswered] = useState(false);
  const failures = useRef(0);
  // when the current run of failures began; a success ends the run
  const failingSince = useRef<number | null>(null);
  const [nonce, setNonce] = useState(0);
  // The verdict belongs to the session it was probed for. Signed out nothing
  // probes, so a strip that was up at logout would stay up on the login screen
  // (even against a new server that answers) until the next sign-in.
  const [probedFor, setProbedFor] = useState(token);
  if (probedFor !== token) {
    setProbedFor(token);
    setOnline(true);
    setChecked(false);
    setLongOffline(false);
    setAnswered(false);
  }

  useEffect(() => {
    if (!token) {
      // here, not on every run: a retry must not restart the long-offline clock
      failures.current = 0;
      failingSince.current = null;
      return;
    }
    let cancelled = false;
    // A foreground event that lands while a probe is awaiting `fetch` has no
    // pending timeout to clear, so without this generation stamp the old chain
    // would keep rescheduling itself next to the new one and double the rate.
    let generation = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const probe = async (gen: number) => {
      let ok = false;
      let replied = false;
      try {
        const controller = new AbortController();
        const abort = setTimeout(() => controller.abort(), 6000);
        const sentAt = Date.now();
        const response = await fetch(`${serverUrl}/health`, { signal: controller.signal });
        const receivedAt = Date.now();
        replied = true;
        ok = response.ok;
        if (ok) {
          // The server's clock rides along (utils/serverClock). A body that is
          // not ours leaves the last reading as it was and the probe a success;
          // the abort still covers the read, so a stalled body cannot stop the
          // probes for good.
          try {
            const body = (await response.json()) as { time?: unknown } | null;
            if (typeof body?.time === 'string') noteServerTime(body.time, sentAt, receivedAt);
          } catch {
            // not JSON, or cut off
          }
        }
        clearTimeout(abort);
      } catch {
        ok = false;
      }
      if (cancelled || gen !== generation) return;

      if (ok) {
        failures.current = 0;
        failingSince.current = null;
        setOnline(true);
        setLongOffline(false);
        setLastOkAt(Date.now());
      } else {
        failures.current += 1;
        failingSince.current ??= Date.now();
        if (failures.current >= FAILURES_BEFORE_OFFLINE) setOnline(false);
        if (Date.now() - failingSince.current >= LONG_OFFLINE_MS) setLongOffline(true);
      }
      setAnswered(replied && !ok);
      setChecked(true);
      timer = setTimeout(() => void probe(gen), ok ? HEALTHY_INTERVAL_MS : UNHEALTHY_INTERVAL_MS);
    };

    const restart = () => {
      generation += 1;
      if (timer) clearTimeout(timer);
      void probe(generation);
    };

    restart();
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') restart();
    });

    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      subscription.remove();
    };
  }, [serverUrl, nonce, token]);

  return { online, checked, lastOkAt, longOffline, answered, retry: () => setNonce((n) => n + 1) };
}

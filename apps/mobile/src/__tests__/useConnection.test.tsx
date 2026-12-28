/**
 * The connection probe across a logout. Signed out nothing probes, and the
 * verdict used to stay where the last probe left it: a strip that was up when
 * the friend logged out (a dead address swapped for a new server, or a plain
 * logout from Ben while offline) stayed on the login screen even though the new
 * server answered, and a re-login against a server still down called it gone
 * after one failure, with "Adres değişmiş olabilir" at once.
 */
import { act, create, type ReactTestRenderer } from 'react-test-renderer';

import { useConnection, type ConnectionState } from '@/hooks/useConnection';
import { useAuth } from '@/store/auth';

/** a server that does not answer */
async function down(_url: string): Promise<Response> {
  throw new Error('Network request failed');
}

const fetchMock = jest.fn(down);

/** lets the probe's rejected fetch settle, then runs the clock forward */
async function advance(ms: number) {
  await act(async () => {
    await jest.advanceTimersByTimeAsync(ms);
  });
}

describe('useConnection', () => {
  const seen: { state?: ConnectionState } = {};

  function Probe() {
    seen.state = useConnection();
    return null;
  }

  let tree: ReactTestRenderer | undefined;

  beforeEach(() => {
    jest.useFakeTimers();
    fetchMock.mockReset().mockImplementation(down);
    global.fetch = fetchMock as unknown as typeof fetch;
    act(() => useAuth.setState({ token: 'tok', serverUrl: 'http://eski.example' }));
  });

  afterEach(() => {
    if (tree) act(() => tree!.unmount());
    tree = undefined;
    act(() => useAuth.setState({ token: null }));
    jest.useRealTimers();
  });

  async function render() {
    act(() => {
      tree = create(<Probe />);
    });
    await advance(0);
  }

  it('clears an offline verdict on logout and starts a fresh count at the next sign-in', async () => {
    await render();
    // two failures 8 s apart, then past the 2 minutes that say the address moved
    await advance(8_000);
    expect(seen.state).toMatchObject({ online: false, checked: true });
    await advance(2 * 60_000);
    expect(seen.state?.longOffline).toBe(true);

    // the new server answers, but nothing probes signed out
    fetchMock.mockImplementation(async () => new Response('{"ok":true}', { status: 200 }));
    act(() => useAuth.setState({ token: null, serverUrl: 'http://yeni.example' }));
    expect(seen.state).toMatchObject({ online: true, checked: false, longOffline: false });
    const probesAtLogout = fetchMock.mock.calls.length;
    await advance(20 * 60_000);
    expect(fetchMock).toHaveBeenCalledTimes(probesAtLogout);
    expect(seen.state).toMatchObject({ online: true, checked: false, longOffline: false });

    // signed in again against a server that is still down: one failure is not
    // an outage yet, and the old run of failures is not this one's
    fetchMock.mockImplementation(down);
    act(() => useAuth.setState({ token: 'tok2' }));
    await advance(0);
    expect(fetchMock.mock.calls.length).toBe(probesAtLogout + 1);
    expect(seen.state).toMatchObject({ online: true, checked: true, longOffline: false });
    await advance(8_000);
    expect(seen.state).toMatchObject({ online: false, checked: true, longOffline: false });
  });

  it('tells a server that is down behind its tunnel from a phone with no connection', async () => {
    await render();
    await advance(8_000);
    expect(seen.state).toMatchObject({ online: false, answered: false });
    // Cloudflare's page for a sleeping PC: something answered, not our server
    fetchMock.mockImplementation(async () => new Response('error 1033', { status: 530 }));
    await advance(8_000);
    expect(seen.state).toMatchObject({ online: false, answered: true });
    fetchMock.mockImplementation(async () => new Response('{"ok":true}', { status: 200 }));
    await advance(8_000);
    expect(seen.state).toMatchObject({ online: true, answered: false });
  });

  // the reset belongs to the logout alone: a retry while down keeps the run going
  it('keeps the long-offline clock running across a retry', async () => {
    await render();
    await advance(90_000);
    expect(seen.state).toMatchObject({ online: false, longOffline: false });
    act(() => seen.state!.retry());
    await advance(40_000);
    expect(seen.state).toMatchObject({ online: false, longOffline: true });
  });
});

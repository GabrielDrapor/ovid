import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { UserProvider, useUser } from '../../../src/contexts/UserContext';

const current = { id: 14, name: 'Jan', email: 'j@example.org', picture: '' };
const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status });
const auth = vi.fn<() => Promise<Response>>();
const credits = vi.fn<() => Promise<Response>>();
const verify = vi.fn<() => Promise<Response>>();
const mount = () => renderHook(useUser, { wrapper: UserProvider });
const tick = (ms = 0) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

beforeEach(() => {
  vi.useFakeTimers();
  auth.mockReset().mockImplementation(async () => json({ user: current }));
  verify.mockReset();
  credits
    .mockReset()
    .mockImplementation(async () => json({ credits: 10, packages: [] }));
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      if (url === '/api/auth/me') return auth();
      if (url === '/api/credits') return credits();
      if (url.startsWith('/api/stripe/verify-session')) return verify();
      if (url === '/api/auth/logout') return json({ success: true });
      throw new Error('Unexpected request');
    })
  );
});

afterEach(() => {
  history.replaceState(null, '', '/');
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('session recovery', () => {
  it('offers recovery immediately on an offline launch and retries when online', async () => {
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    auth.mockRejectedValueOnce(new Error('offline'));
    const { result } = mount();
    await tick();
    expect(result.current.authUnavailable).toBe(true);
    await tick(2000);
    expect(auth).toHaveBeenCalledTimes(1);
    online.mockReturnValue(true);
    window.dispatchEvent(new Event('online'));
    await tick();
    expect(result.current.user).toEqual(current);
  });

  it('handles an interrupted launch without signing out or waiting for credits', async () => {
    auth.mockResolvedValueOnce(json({}, 503));
    credits.mockReturnValueOnce(new Promise(() => {}));
    const { result } = mount();
    await tick();
    expect(result.current.loading).toBe(true);
    await tick(400);
    expect(result.current.loading).toBe(false);
    expect(result.current.user).toEqual(current);
    expect(result.current.credits).toBeNull();
    expect(auth).toHaveBeenCalledTimes(2);
  });

  it('distinguishes an unreachable server from a confirmed guest and retries online', async () => {
    auth
      .mockRejectedValueOnce(new Error('offline'))
      .mockRejectedValueOnce(new Error('offline'));
    const { result } = mount();
    await tick();
    await tick(400);
    expect(result.current.authUnavailable).toBe(true);
    window.dispatchEvent(new Event('online'));
    await tick();
    expect(result.current.authUnavailable).toBe(false);
    expect(result.current.user).toEqual(current);
    await tick(30000);
    expect(auth).toHaveBeenCalledTimes(3);
  });

  it('keeps the account through a resume network failure but honors a real sign-out', async () => {
    const { result } = mount();
    await tick();
    auth.mockRejectedValueOnce(new Error('connection lost'));
    document.dispatchEvent(new Event('visibilitychange'));
    await tick();
    expect(result.current.user).toEqual(current);
    auth.mockResolvedValueOnce(json({ user: null }));
    window.dispatchEvent(
      new PageTransitionEvent('pageshow', { persisted: true })
    );
    await tick();
    expect(result.current.user).toBeNull();
    expect(result.current.authUnavailable).toBe(false);
    expect(result.current.credits).toBeNull();
  });

  it('does not let a delayed foreground check undo logout', async () => {
    const { result } = mount();
    await tick();
    let resolve!: (r: Response) => void;
    auth.mockReturnValueOnce(
      new Promise((r) => {
        resolve = r;
      })
    );
    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event('online'));
    expect(auth).toHaveBeenCalledTimes(2);
    await act(() => result.current.logout());
    resolve(json({ user: current }));
    await tick();
    expect(result.current.user).toBeNull();
    expect(result.current.credits).toBeNull();
  });

  it('ignores delayed balance and payment replies from the previous account', async () => {
    history.replaceState(null, '', '/?payment=success&session_id=cs_test');
    let finishPayment!: (r: Response) => void;
    let finishCredits!: (r: Response) => void;
    verify.mockReturnValueOnce(new Promise((r) => (finishPayment = r)));
    credits.mockReturnValueOnce(new Promise((r) => (finishCredits = r)));
    const { result } = mount();
    await tick();
    auth.mockResolvedValueOnce(json({ user: { ...current, id: 29 } }));
    await act(() => result.current.refreshUser());
    await tick();
    expect(result.current.user?.id).toBe(29);
    finishPayment(json({ success: true, credits: 450 }));
    finishCredits(json({ credits: 500, packages: [] }));
    await tick();
    expect(result.current.credits).toBe(10);
    expect(result.current.paymentNotice).toBeNull();
  });
});

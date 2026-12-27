import React, {
  createContext,
  useContext,
  useState,
  useEffect,
  useRef,
  ReactNode,
  useCallback,
} from 'react';
import { fetchApi } from '../utils/api';
import { forgetBook } from '../utils/pwa-resume';

export interface User {
  id: number;
  email: string;
  name: string;
  picture: string;
}

export interface CreditPackage {
  id: string;
  credits: number;
  price: number;
  currency: string;
  name: string;
}

/** What happened to a Stripe checkout the user just came back from. */
export type PaymentNotice =
  | { kind: 'added'; creditsAdded?: number }
  // Paid but not confirmed yet (slow payment method, or verifying failed):
  // the webhook adds the credits shortly.
  | { kind: 'pending' }
  | { kind: 'cancelled' };

interface UserContextType {
  user: User | null;
  loading: boolean;
  authUnavailable: boolean;
  credits: number | null;
  creditPackages: CreditPackage[];
  paymentNotice: PaymentNotice | null;
  clearPaymentNotice: () => void;
  login: () => void;
  logout: () => Promise<void>;
  refreshUser: () => Promise<void>;
  refreshCredits: () => Promise<void>;
  purchaseCredits: (packageId: string) => Promise<void>;
}

const UserContext = createContext<UserContextType | undefined>(undefined);

interface UserProviderProps {
  children?: ReactNode;
}

export const UserProvider: React.FC<UserProviderProps> = ({ children }) => {
  // undefined means that the server hasn't answered yet. Only a confirmed
  // guest should see the sign-in prompt.
  const [identity, setIdentity] = useState<User | null>();
  const [failures, setFailures] = useState(0);
  const authRequest = useRef<AbortController | null>(null);
  const account = useRef<number | null>();
  const accountChanges = useRef(0);
  const creditsRequest = useRef(0);
  const user = identity ?? null;
  const authUnavailable =
    identity === undefined &&
    (failures >= 2 || (failures > 0 && !navigator.onLine));
  const loading = identity === undefined && !authUnavailable;
  const [credits, setCredits] = useState<number | null>(null);
  const [creditPackages, setCreditPackages] = useState<CreditPackage[]>([]);
  const [paymentNotice, setPaymentNotice] = useState<PaymentNotice | null>(
    null
  );
  const clearPaymentNotice = useCallback(() => setPaymentNotice(null), []);

  const confirmIdentity = useCallback((next: User | null) => {
    const id = next?.id ?? null;
    if (account.current !== undefined && account.current !== id) {
      forgetBook();
      accountChanges.current++;
      creditsRequest.current++;
      setCredits(null);
      setCreditPackages([]);
      setPaymentNotice(null);
    }
    account.current = id;
    setIdentity(next);
    setFailures(0);
  }, []);

  const refreshCredits = useCallback(async () => {
    const request = ++creditsRequest.current;
    try {
      const response = await fetchApi('/api/credits');
      const data = (await response.json()) as {
        credits: number;
        packages: CreditPackage[];
      };
      if (request !== creditsRequest.current) return;
      setCredits(data.credits);
      setCreditPackages(data.packages);
    } catch (error) {
      console.error('Failed to fetch credits:', error);
    }
  }, []);

  const refreshUser = useCallback(async () => {
    if (authRequest.current) return;
    const controller = new AbortController();
    authRequest.current = controller;
    const timeout = window.setTimeout(() => controller.abort(), 8000);
    try {
      const response = await fetch('/api/auth/me', {
        signal: controller.signal,
        cache: 'no-store',
      });
      if (!response.ok && response.status !== 401) throw new Error();
      const next =
        response.status === 401 ? null : (await response.json()).user;
      if (next !== null && !Number.isSafeInteger(next?.id)) throw new Error();
      if (authRequest.current !== controller) return;
      confirmIdentity(next);
    } catch {
      // A network failure says nothing about the cookie. Keep an existing
      // identity, or give a cold launch time to reconnect.
      if (authRequest.current === controller) setFailures((n) => n + 1);
    } finally {
      window.clearTimeout(timeout);
      if (authRequest.current === controller) authRequest.current = null;
    }
  }, [confirmIdentity]);

  useEffect(() => {
    const onVisible = () => {
      if (!document.hidden) void refreshUser();
    };
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) onVisible();
    };
    void refreshUser();
    window.addEventListener('online', onVisible);
    window.addEventListener('pageshow', onPageShow);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.removeEventListener('online', onVisible);
      window.removeEventListener('pageshow', onPageShow);
      document.removeEventListener('visibilitychange', onVisible);
      authRequest.current?.abort();
      authRequest.current = null;
    };
  }, [refreshUser]);

  useEffect(() => {
    if (!failures) return;
    const delay = [350, 2000, 10000, 30000][Math.min(failures - 1, 3)];
    const timer = window.setTimeout(() => {
      if (!document.hidden && navigator.onLine) void refreshUser();
    }, delay);
    return () => window.clearTimeout(timer);
  }, [failures, refreshUser]);

  // Credits don't block showing the account or resuming a book.
  useEffect(() => {
    if (user?.id != null) void refreshCredits();
  }, [user?.id, refreshCredits]);

  // Check for payment success/cancel in URL
  useEffect(() => {
    const urlParams = new URLSearchParams(window.location.search);
    const payment = urlParams.get('payment');
    const sessionId = urlParams.get('session_id');

    if (payment === 'success' && sessionId) {
      const started = accountChanges.current;
      // Verify the checkout session and add credits
      const verifyPayment = async () => {
        try {
          const response = await fetchApi(
            `/api/stripe/verify-session?session_id=${sessionId}`
          );
          const data = (await response.json()) as {
            success: boolean;
            credits?: number;
            creditsAdded?: number;
          };
          if (started !== accountChanges.current) return;
          if (data.success && data.credits !== undefined) {
            setCredits(data.credits);
            setPaymentNotice({
              kind: 'added',
              creditsAdded: data.creditsAdded,
            });
          } else {
            setPaymentNotice({ kind: 'pending' });
          }
        } catch (error) {
          if (started !== accountChanges.current) return;
          console.error('Error verifying payment:', error);
          setPaymentNotice({ kind: 'pending' });
          await refreshCredits();
        }
      };
      verifyPayment();
      // Remove the query params from URL
      window.history.replaceState({}, '', window.location.pathname);
    } else if (payment === 'cancelled') {
      setPaymentNotice({ kind: 'cancelled' });
      window.history.replaceState({}, '', window.location.pathname);
    }
  }, [refreshCredits]);

  const login = () => {
    // Redirect to Google OAuth
    window.location.href = '/api/auth/google';
  };

  const logout = async () => {
    try {
      await fetchApi('/api/auth/logout', { method: 'POST' });
      authRequest.current?.abort();
      authRequest.current = null;
      confirmIdentity(null);
    } catch (error) {
      console.error('Logout failed:', error);
    }
  };

  const purchaseCredits = async (packageId: string) => {
    try {
      const response = await fetchApi('/api/stripe/checkout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ packageId }),
      });

      const data = (await response.json()) as { url: string };
      // Redirect to Stripe checkout
      window.location.href = data.url;
    } catch (error) {
      console.error('Failed to purchase credits:', error);
      throw error;
    }
  };

  return (
    <UserContext.Provider
      value={{
        user,
        loading,
        authUnavailable,
        credits,
        creditPackages,
        paymentNotice,
        clearPaymentNotice,
        login,
        logout,
        refreshUser,
        refreshCredits,
        purchaseCredits,
      }}
    >
      {children}
    </UserContext.Provider>
  );
};

export function useUser() {
  const context = useContext(UserContext);
  if (context === undefined) {
    throw new Error('useUser must be used within a UserProvider');
  }
  return context;
}

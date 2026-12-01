import { router } from 'expo-router';
import {
  createContext,
  type PropsWithChildren,
  use,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from 'react';
import { ApiClient } from './api-client';
import { clearCache } from './cache';
import { installCrashReporter } from './crash';
import { nextStep, type Step } from './flow';
import { tokenStore } from './storage';
import { tearDownPush } from './push';
import type { KycStatus, Me, Source } from './types';

// Android emulator reaches the host machine at 10.0.2.2. Set EXPO_PUBLIC_API_URL for devices.
const API_URL = process.env.EXPO_PUBLIC_API_URL ?? 'http://10.0.2.2:4000';

interface SessionValue {
  api: ApiClient;
  loading: boolean;
  signedIn: boolean;
  me: Me | null;
  kyc: KycStatus | null;
  sources: Source[];
  step: Step | null;
  /** Reload profile, KYC and sources; returns where the user should be now. */
  refresh: () => Promise<Step | null>;
  signedInWith: (tokens: { accessToken: string; refreshToken: string }) => Promise<void>;
  signOut: () => Promise<void>;
  /** Navigate to the next onboarding step (or home). */
  goNext: () => Promise<void>;
}

const SessionContext = createContext<SessionValue | null>(null);

export function useSession(): SessionValue {
  const v = use(SessionContext);
  if (!v) throw new Error('useSession must be used inside <SessionProvider>');
  return v;
}

export function SessionProvider({ children }: PropsWithChildren) {
  const [signedIn, setSignedIn] = useState(false);
  const [loading, setLoading] = useState(true);
  const [me, setMe] = useState<Me | null>(null);
  const [kyc, setKyc] = useState<KycStatus | null>(null);
  const [sources, setSources] = useState<Source[]>([]);

  const api = useMemo(
    () =>
      new ApiClient({ baseUrl: API_URL, store: tokenStore, onSignedOut: () => setSignedIn(false) }),
    [],
  );

  useEffect(() => installCrashReporter(api), [api]);

  const refresh = useCallback(async (): Promise<Step | null> => {
    if (!(await api.isSignedIn())) {
      setSignedIn(false);
      return null;
    }
    const [m, k, s] = await Promise.all([
      api.get<Me>('/v1/me'),
      api.get<KycStatus>('/v1/kyc'),
      api.get<{ sources: Source[] }>('/v1/sources'),
    ]);
    setMe(m);
    setKyc(k);
    setSources(s.sources);
    setSignedIn(true);
    return nextStep(m, k, s.sources.filter((x) => x.status === 'ACTIVE').length);
  }, [api]);

  useEffect(() => {
    refresh()
      .catch(() => undefined)
      .finally(() => setLoading(false));
  }, [refresh]);

  const value: SessionValue = {
    api,
    loading,
    signedIn,
    me,
    kyc,
    sources,
    step: me && kyc ? nextStep(me, kyc, sources.filter((x) => x.status === 'ACTIVE').length) : null,
    refresh,
    signedInWith: async (tokens) => {
      await api.saveTokens(tokens);
      await refresh();
    },
    signOut: async () => {
      await tearDownPush(api);
      await api.signOut();
      await clearCache();
      setMe(null);
      setKyc(null);
      setSources([]);
      setSignedIn(false);
    },
    goNext: async () => {
      const step = await refresh();
      if (step) router.replace(step);
    },
  };
  return <SessionContext value={value}>{children}</SessionContext>;
}

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { api, type MastersResponse } from './api';
import { useAuth } from './auth';

interface MastersContextValue {
  masters: MastersResponse | null;
  loading: boolean;
  error: Error | null;
  reload: () => void;
}

const MastersContext = createContext<MastersContextValue | null>(null);

export function MastersProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const [masters, setMasters] = useState<MastersResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (!user) {
      setMasters(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    api
      .masters()
      .then((result) => {
        if (!cancelled) setMasters(result);
      })
      .catch((err: Error) => {
        if (!cancelled) setError(err);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [user, tick]);

  const reload = useCallback(() => setTick((t) => t + 1), []);
  const value = useMemo(() => ({ masters, loading, error, reload }), [masters, loading, error, reload]);
  return <MastersContext.Provider value={value}>{children}</MastersContext.Provider>;
}

export function useMasters(): MastersContextValue {
  const context = useContext(MastersContext);
  if (!context) throw new Error('MastersProvider is missing');
  return context;
}

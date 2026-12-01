import { useEffect, useRef, useState } from 'react';

export function useAutoFire(opts: {
  enabled: boolean;
  intervalSec: number;
  inFlight: boolean;
  onFire: () => Promise<void> | void;
}) {
  const { enabled, intervalSec, inFlight, onFire } = opts;
  const safeIntervalSec = Math.max(5, intervalSec);
  const [countdown, setCountdown] = useState<{ interval: number; remaining: number }>({
    interval: safeIntervalSec,
    remaining: safeIntervalSec,
  });
  const [tabHidden, setTabHidden] = useState<boolean>(() =>
    typeof document !== 'undefined' ? document.visibilityState === 'hidden' : false,
  );

  const onFireRef = useRef(onFire);
  const inFlightRef = useRef(inFlight);

  useEffect(() => {
    onFireRef.current = onFire;
  }, [onFire]);

  useEffect(() => {
    inFlightRef.current = inFlight;
  }, [inFlight]);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const onVis = () => setTabHidden(document.visibilityState === 'hidden');
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, []);

  useEffect(() => {
    if (!enabled) return;

    const timer = window.setInterval(() => {
      if (inFlightRef.current) return;
      setCountdown((prev) => {
        const cur = prev.interval === safeIntervalSec ? prev.remaining : safeIntervalSec;
        if (cur <= 1) {
          void onFireRef.current();
          return { interval: safeIntervalSec, remaining: safeIntervalSec };
        }
        return { interval: safeIntervalSec, remaining: cur - 1 };
      });
    }, 1000);

    return () => window.clearInterval(timer);
  }, [enabled, safeIntervalSec]);

  const remainingSec =
    enabled && countdown.interval === safeIntervalSec ? countdown.remaining : safeIntervalSec;
  const progress = enabled ? 1 - remainingSec / safeIntervalSec : 0;

  return {
    remainingSec,
    progress: Math.max(0, Math.min(1, progress)),
    tabHidden,
  };
}

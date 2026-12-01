import { ArrowRight, Radio, RefreshCw } from 'lucide-react';
import type { DashboardState } from '../../../shared/api-types';
import { formatMs } from '@/lib/format';

export function AudienceLine({
  state,
  eventName,
  onOpenSubscribeHelp,
}: {
  state: DashboardState | null;
  eventName: 'webcam.message' | 'webcam.snapshot';
  onOpenSubscribeHelp: () => void;
}) {
  const pushEnabled = state?.config.pushEnabled ?? true;
  const pollEnabled = state?.config.pollEnabled ?? true;

  const pushCount = pushEnabled
    ? (state?.push.filter((p) => p.eventName === eventName).length ?? 0)
    : 0;
  const activePollers = pollEnabled
    ? (state?.pollers.filter((p) => p.eventName === eventName && p.status !== 'gone') ?? [])
    : [];
  const pollCount = activePollers.length;
  const shortestPollMs =
    activePollers.length > 0 ? Math.min(...activePollers.map((p) => p.nextPollMs)) : null;

  if (pushCount === 0 && pollCount === 0) {
    return (
      <div className="flex flex-wrap items-center gap-1.5 text-[11px] leading-relaxed text-muted">
        <span>
          No subscribers for <code className="font-mono text-fg">{eventName}</code> yet. Events are kept
          (last 200), so reconnecting or polling clients will catch up.
        </span>
        <button
          type="button"
          onClick={onOpenSubscribeHelp}
          className="inline-flex items-center gap-0.5 font-medium text-push hover:underline cursor-pointer"
        >
          How to subscribe
          <ArrowRight className="h-3 w-3" />
        </button>
      </div>
    );
  }

  return (
    <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted tabular-nums">
      <span>Will deliver to</span>
      {pushCount > 0 && (
        <span className="inline-flex items-center gap-1 font-medium text-push">
          <Radio className="h-3 w-3" />
          {pushCount} push {pushCount === 1 ? 'stream' : 'streams'}
        </span>
      )}
      {pushCount > 0 && pollCount > 0 && <span className="text-line-strong">·</span>}
      {pollCount > 0 && (
        <span className="inline-flex items-center gap-1 font-medium text-poll">
          <RefreshCw className="h-3 w-3" />
          {pollCount} {pollCount === 1 ? 'poller' : 'pollers'}
          {shortestPollMs != null && (
            <span className="font-normal text-muted"> (next ≤ {formatMs(shortestPollMs)})</span>
          )}
        </span>
      )}
    </div>
  );
}

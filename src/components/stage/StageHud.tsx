import { Aperture, Snowflake, Star } from 'lucide-react';
import type { ActiveCaptureNotice } from '@/hooks/useCaptureResponder';

export function StageHud({
  frozen,
  ready,
  deviceLabel,
  dimensions,
  isPrimary,
  onMakePrimary,
  activeNotice,
}: {
  frozen: boolean;
  ready: boolean;
  deviceLabel: string;
  dimensions: { width: number; height: number } | null;
  isPrimary: boolean;
  onMakePrimary?: () => void;
  activeNotice: ActiveCaptureNotice | null;
}) {
  return (
    <div className="pointer-events-none absolute inset-x-0 top-0 z-10 flex flex-col gap-2 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          {frozen ? (
            <span className="inline-flex items-center gap-1.5 rounded-md border border-event/45 bg-zinc-950/75 px-2 py-0.5 text-[11px] font-semibold tracking-wide text-event backdrop-blur-sm">
              <Snowflake className="h-3 w-3" />
              FROZEN
            </span>
          ) : ready ? (
            <span className="inline-flex items-center gap-1.5 rounded-md border border-live/45 bg-zinc-950/75 px-2 py-0.5 text-[11px] font-semibold tracking-wide text-zinc-100 backdrop-blur-sm">
              <span className="h-2 w-2 rounded-full bg-live animate-pulse" />
              LIVE
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 rounded-md border border-zinc-700 bg-zinc-950/75 px-2 py-0.5 text-[11px] font-medium text-zinc-400 backdrop-blur-sm">
              OFFLINE
            </span>
          )}

          {deviceLabel && ready && (
            <span className="max-w-[200px] truncate rounded-md border border-white/10 bg-zinc-950/65 px-2 py-0.5 text-[11px] text-zinc-200 backdrop-blur-sm">
              {deviceLabel}
            </span>
          )}

          {dimensions && ready && (
            <span className="rounded-md border border-white/10 bg-zinc-950/65 px-2 py-0.5 font-mono text-[11px] tabular-nums text-zinc-300 backdrop-blur-sm">
              {dimensions.width}×{dimensions.height}
            </span>
          )}
        </div>

        <div className="pointer-events-auto flex items-center gap-1.5">
          {isPrimary ? (
            <span className="inline-flex items-center gap-1 rounded-md border border-push/40 bg-zinc-950/75 px-2 py-0.5 text-[11px] font-medium text-push backdrop-blur-sm">
              <Star className="h-3 w-3 fill-current" />
              Primary camera
            </span>
          ) : onMakePrimary ? (
            <button
              type="button"
              onClick={onMakePrimary}
              className="inline-flex items-center gap-1 rounded-md border border-white/15 bg-zinc-950/75 px-2 py-0.5 text-[11px] font-medium text-zinc-200 backdrop-blur-sm transition-colors hover:border-push/50 hover:text-push cursor-pointer"
            >
              <Star className="h-3 w-3" />
              Make primary
            </button>
          ) : null}
        </div>
      </div>

      {activeNotice && (
        <div className="inline-flex w-fit items-center gap-2 rounded-md border border-push/40 bg-zinc-950/85 px-2.5 py-1 text-[11px] text-zinc-100 shadow-md backdrop-blur-sm">
          <Aperture className="h-3.5 w-3.5 text-push animate-spin" />
          <span>
            Captured ({activeNotice.kind}) · <strong className="font-medium text-push">{activeNotice.reason}</strong>
          </span>
        </div>
      )}
    </div>
  );
}

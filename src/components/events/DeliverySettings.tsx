import { useState } from 'react';
import { ChevronDown, ChevronRight, SlidersHorizontal } from 'lucide-react';
import { toast } from 'sonner';
import type { EventsConfig } from '../../../shared/api-types';
import { Switch } from '@/components/ui/switch';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { formatMs } from '@/lib/format';

const HEARTBEAT_OPTIONS = [5000, 15000, 30000];
const NEXT_POLL_OPTIONS = [1000, 3000, 5000, 10000];

export function DeliverySettings({
  config,
  onUpdate,
}: {
  config: EventsConfig;
  onUpdate: (patch: Partial<EventsConfig>) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  const apply = async (patch: Partial<EventsConfig>) => {
    setBusy(true);
    try {
      await onUpdate(patch);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to update delivery settings');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="border-t border-line pt-2.5">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="flex w-full items-center justify-between text-[11px] font-medium text-muted transition-colors hover:text-fg cursor-pointer"
      >
        <span className="inline-flex items-center gap-1.5">
          {open ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
          <SlidersHorizontal className="h-3 w-3" />
          Delivery settings
        </span>
        <span className="font-mono text-[10px] text-muted-2 tabular-nums">
          push {config.pushEnabled ? 'on' : 'off'} · poll {config.pollEnabled ? 'on' : 'off'} · ♥{' '}
          {formatMs(config.heartbeatMs)}
        </span>
      </button>

      {open && (
        <div className="mt-2.5 grid grid-cols-1 gap-3 rounded-lg border border-line bg-panel-2/45 p-3 sm:grid-cols-2">
          <div className="flex items-center justify-between gap-2">
            <div>
              <div className="text-xs font-medium text-fg">Push streams</div>
              <div className="text-[11px] text-muted">Allow events/stream SSE delivery</div>
            </div>
            <Switch
              checked={config.pushEnabled}
              disabled={busy}
              onCheckedChange={(checked) => void apply({ pushEnabled: checked })}
              aria-label="Toggle push stream delivery"
            />
          </div>

          <div className="flex items-center justify-between gap-2">
            <div>
              <div className="text-xs font-medium text-fg">Polling</div>
              <div className="text-[11px] text-muted">Allow events/poll requests</div>
            </div>
            <Switch
              checked={config.pollEnabled}
              disabled={busy}
              onCheckedChange={(checked) => void apply({ pollEnabled: checked })}
              aria-label="Toggle poll delivery"
            />
          </div>

          <div className="flex items-center justify-between gap-2">
            <label className="text-xs text-muted">Heartbeat interval</label>
            <Select
              value={String(config.heartbeatMs)}
              disabled={busy}
              onValueChange={(v) => void apply({ heartbeatMs: Number(v) })}
            >
              <SelectTrigger className="h-7 w-24 font-mono text-[11px]">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {HEARTBEAT_OPTIONS.map((ms) => (
                  <SelectItem key={ms} value={String(ms)}>
                    {formatMs(ms)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="flex items-center justify-between gap-2">
            <label className="text-xs text-muted">Next poll hint</label>
            <Select
              value={String(config.nextPollMs)}
              disabled={busy}
              onValueChange={(v) => void apply({ nextPollMs: Number(v) })}
            >
              <SelectTrigger className="h-7 w-24 font-mono text-[11px]">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {NEXT_POLL_OPTIONS.map((ms) => (
                  <SelectItem key={ms} value={String(ms)}>
                    {formatMs(ms)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>
      )}
    </div>
  );
}

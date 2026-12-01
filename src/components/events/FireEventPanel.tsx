import { useCallback, useState } from 'react';
import { AlertTriangle, Camera, Send, Sparkles, Timer } from 'lucide-react';
import { toast } from 'sonner';
import type {
  DashboardState,
  EventsConfig,
  FireEventRequest,
  FireEventResponse,
} from '../../../shared/api-types';
import type { CapturedFrame } from '@/hooks/useCamera';
import { useAutoFire } from '@/hooks/useAutoFire';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Kbd } from '@/components/ui/kbd';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { AudienceLine } from './AudienceLine';
import { DeliverySettings } from './DeliverySettings';
import { cn } from '@/lib/utils';

const PRESET_PROMPTS = [
  'What am I holding?',
  'Describe what changed',
  'Check my posture',
];

const INTERVAL_OPTIONS = [10, 30, 60];

export function FireEventPanel({
  state,
  cameraReady,
  frozenFrame,
  grabFrame,
  onFireEvent,
  onUpdateConfig,
  onOpenSubscribeHelp,
}: {
  state: DashboardState | null;
  cameraReady: boolean;
  frozenFrame: CapturedFrame | null;
  grabFrame: () => CapturedFrame | null;
  onFireEvent: (req: FireEventRequest) => Promise<FireEventResponse>;
  onUpdateConfig: (patch: Partial<EventsConfig>) => Promise<void>;
  onOpenSubscribeHelp: () => void;
}) {
  const [eventName, setEventName] = useState<'webcam.message' | 'webcam.snapshot'>('webcam.message');
  const [message, setMessage] = useState('');
  const [attachSnapshot, setAttachSnapshot] = useState(true);
  const [autoFire, setAutoFire] = useState(false);
  const [intervalSec, setIntervalSec] = useState(30);
  const [firing, setFiring] = useState(false);

  const effectiveAttach = eventName === 'webcam.snapshot' ? true : attachSnapshot;
  const trimmedMessage = message.trim();

  const canFire =
    !firing &&
    (eventName === 'webcam.snapshot'
      ? cameraReady || Boolean(frozenFrame)
      : trimmedMessage.length > 0 || (effectiveAttach && (cameraReady || Boolean(frozenFrame))));

  const executeFire = useCallback(
    async (source: 'ui' | 'auto') => {
      if (firing) return;
      setFiring(true);
      try {
        let frame: CapturedFrame | null = null;
        if (effectiveAttach) {
          frame = grabFrame();
          if (!frame && eventName === 'webcam.snapshot') {
            toast.error('Camera frame unavailable for webcam.snapshot');
            return;
          }
        }

        const payload: FireEventRequest = {
          name: eventName,
          message: trimmedMessage || undefined,
          snapshot: frame?.dataUrl,
          frozen: frame?.frozen,
          width: frame?.width,
          height: frame?.height,
          source,
        };

        const res = await onFireEvent(payload);
        const targetParts: string[] = [];
        if (res.pushTargets > 0) {
          targetParts.push(`${res.pushTargets} push ${res.pushTargets === 1 ? 'stream' : 'streams'}`);
        }
        if (res.pollers > 0) {
          targetParts.push(`${res.pollers} ${res.pollers === 1 ? 'poller' : 'pollers'}`);
        }
        const deliverySummary =
          targetParts.length > 0 ? `reached ${targetParts.join(' · ')}` : 'buffered (0 subscribers)';
        toast.success(`Fired ${eventName} · ${res.eventId}`, {
          description: deliverySummary,
        });
      } catch (err) {
        toast.error(err instanceof Error ? err.message : 'Failed to fire event');
      } finally {
        setFiring(false);
      }
    },
    [effectiveAttach, eventName, firing, grabFrame, onFireEvent, trimmedMessage],
  );

  const auto = useAutoFire({
    enabled: autoFire,
    intervalSec,
    inFlight: firing,
    onFire: () => executeFire('auto'),
  });

  const config: EventsConfig = state?.config ?? {
    pushEnabled: true,
    pollEnabled: true,
    heartbeatMs: 15000,
    nextPollMs: 3000,
  };

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center gap-2">
          <Sparkles className="h-3.5 w-3.5 text-event" />
          <CardTitle>Fire MCP Event</CardTitle>
        </div>

        {/* Event type segmented selector */}
        <div className="inline-flex rounded-lg border border-line bg-panel-2/70 p-0.5">
          {(['webcam.message', 'webcam.snapshot'] as const).map((name) => (
            <button
              key={name}
              type="button"
              onClick={() => setEventName(name)}
              className={cn(
                'rounded-md px-2.5 py-1 font-mono text-[11px] font-medium transition-colors cursor-pointer',
                eventName === name
                  ? 'bg-panel text-fg shadow-xs'
                  : 'text-muted hover:text-fg',
              )}
            >
              {name}
            </button>
          ))}
        </div>
      </CardHeader>

      <CardContent className="space-y-3">
        {/* Message input + quick preset chips */}
        <div className="space-y-2">
          <Textarea
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            placeholder={
              eventName === 'webcam.message'
                ? 'Type a prompt or observation for subscribed agents…'
                : 'Optional caption for this snapshot…'
            }
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && canFire) {
                e.preventDefault();
                void executeFire('ui');
              }
            }}
          />

          <div className="flex flex-wrap items-center gap-1.5">
            {PRESET_PROMPTS.map((preset) => (
              <button
                key={preset}
                type="button"
                onClick={() => setMessage(preset)}
                className="rounded-full border border-line bg-panel-2/60 px-2.5 py-0.5 text-[11px] text-muted transition-colors hover:border-line-strong hover:text-fg cursor-pointer"
              >
                {preset}
              </button>
            ))}
          </div>
        </div>

        {/* Snapshot attach + Auto-fire row */}
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line bg-panel-2/40 px-3 py-2">
          <div className="flex items-center gap-2.5">
            <Switch
              id="attach-snapshot"
              checked={effectiveAttach}
              disabled={eventName === 'webcam.snapshot'}
              onCheckedChange={setAttachSnapshot}
            />
            <label
              htmlFor="attach-snapshot"
              className="flex items-center gap-2 text-xs text-fg cursor-pointer select-none"
            >
              <span>Attach camera snapshot</span>
              {effectiveAttach && (
                <span className="inline-flex items-center gap-1 rounded border border-line bg-panel px-1.5 py-0.5 text-[10px] text-muted">
                  {frozenFrame ? (
                    <>
                      <img
                        src={frozenFrame.dataUrl}
                        alt="Frozen preview"
                        className="h-4 w-6 rounded-xs object-cover"
                      />
                      <span>frozen</span>
                    </>
                  ) : (
                    <>
                      <Camera className="h-3 w-3 text-push" />
                      <span>{cameraReady ? 'live frame' : 'no cam'}</span>
                    </>
                  )}
                </span>
              )}
            </label>
          </div>

          <div className="flex items-center gap-2">
            <Switch
              id="auto-fire"
              checked={autoFire}
              onCheckedChange={setAutoFire}
            />
            <label
              htmlFor="auto-fire"
              className="inline-flex items-center gap-1 text-xs text-muted cursor-pointer select-none"
            >
              <Timer className="h-3.5 w-3.5" />
              <span>Auto</span>
            </label>
            <Select
              value={String(intervalSec)}
              onValueChange={(v) => setIntervalSec(Number(v))}
            >
              <SelectTrigger className="h-7 w-18 font-mono text-[11px]" aria-label="Auto-fire interval">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {INTERVAL_OPTIONS.map((s) => (
                  <SelectItem key={s} value={String(s)}>
                    {s}s
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {autoFire && (
              <span className="font-mono text-[11px] tabular-nums text-event">
                {auto.remainingSec}s
              </span>
            )}
          </div>
        </div>

        {autoFire && auto.tabHidden && (
          <div className="flex items-center gap-1.5 rounded-lg border border-event/35 bg-event/10 px-2.5 py-1.5 text-[11px] text-event">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
            <span>Tab is hidden — browsers may throttle camera frames during background auto-fire.</span>
          </div>
        )}

        {/* Audience + Primary Fire button */}
        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <div className="min-w-0 flex-1">
            <AudienceLine
              state={state}
              eventName={eventName}
              onOpenSubscribeHelp={onOpenSubscribeHelp}
            />
          </div>

          <Button
            variant="accent"
            size="lg"
            disabled={!canFire}
            onClick={() => void executeFire('ui')}
            className="relative shrink-0 gap-2"
          >
            {autoFire ? (
              <svg className="h-4 w-4 -rotate-90" viewBox="0 0 20 20" aria-hidden="true">
                <circle
                  cx="10"
                  cy="10"
                  r="7.5"
                  fill="none"
                  stroke="currentColor"
                  strokeOpacity="0.25"
                  strokeWidth="2.5"
                />
                <circle
                  cx="10"
                  cy="10"
                  r="7.5"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.5"
                  strokeDasharray={47.1}
                  strokeDashoffset={47.1 * (1 - auto.progress)}
                  strokeLinecap="round"
                />
              </svg>
            ) : (
              <Send className="h-3.5 w-3.5" />
            )}
            <span>{firing ? 'Firing…' : 'Fire event'}</span>
            <Kbd className="hidden border-zinc-900/25 bg-zinc-950/15 text-zinc-950 sm:inline-flex">
              ⌘↵
            </Kbd>
          </Button>
        </div>

        <DeliverySettings config={config} onUpdate={onUpdateConfig} />
      </CardContent>
    </Card>
  );
}

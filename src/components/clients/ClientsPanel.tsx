import { Camera, Radio, RefreshCw, Users } from 'lucide-react';
import { toast } from 'sonner';
import type { DashboardState, EventsConfig } from '../../../shared/api-types';
import type { PulseEvent } from '@/lib/feed';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { PushStreamRow } from './PushStreamRow';
import { PollerRow } from './PollerRow';
import { CallerRow } from './CallerRow';
import { CameraTabRow } from './CameraTabRow';

export function ClientsPanel({
  state,
  currentTabId,
  nowMs,
  lastPulse,
  onDropPush,
  onRevokePush,
  onRevokePoll,
  onMakePrimary,
  onUpdateConfig,
}: {
  state: DashboardState | null;
  currentTabId: string;
  nowMs: number;
  lastPulse: PulseEvent | null;
  onDropPush: (streamId: string) => Promise<void>;
  onRevokePush: (streamId: string) => Promise<void>;
  onRevokePoll: (pollerId: string) => Promise<void>;
  onMakePrimary: (tabId: string) => Promise<void>;
  onUpdateConfig: (patch: Partial<EventsConfig>) => Promise<void>;
}) {
  const push = state?.push ?? [];
  const pollers = state?.pollers ?? [];
  const callers = state?.callers ?? [];
  const tabs = state?.tabs ?? [];
  const config = state?.config ?? {
    pushEnabled: true,
    pollEnabled: true,
    heartbeatMs: 15000,
    nextPollMs: 3000,
  };

  const subsTotal = push.length + pollers.length;

  const toggleConfig = async (patch: Partial<EventsConfig>) => {
    try {
      await onUpdateConfig(patch);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to update delivery config');
    }
  };

  return (
    <Card>
      <CardHeader className="flex-wrap">
        <div className="flex items-center gap-2">
          <Users className="h-3.5 w-3.5 text-push" />
          <CardTitle>Live Clients & Subscriptions</CardTitle>
        </div>

        {/* Quick delivery toggles */}
        <div className="flex items-center gap-3 text-[11px] text-muted">
          <label className="inline-flex items-center gap-1.5 cursor-pointer select-none">
            <span>Push</span>
            <Switch
              checked={config.pushEnabled}
              onCheckedChange={(checked) => void toggleConfig({ pushEnabled: checked })}
              aria-label="Enable push delivery"
            />
          </label>
          <label className="inline-flex items-center gap-1.5 cursor-pointer select-none">
            <span>Poll</span>
            <Switch
              checked={config.pollEnabled}
              onCheckedChange={(checked) => void toggleConfig({ pollEnabled: checked })}
              aria-label="Enable poll delivery"
            />
          </label>
        </div>
      </CardHeader>

      <CardContent>
        <Tabs defaultValue="subscriptions">
          <TabsList className="mb-3 grid w-full grid-cols-3">
            <TabsTrigger value="subscriptions" className="tabular-nums">
              Subscriptions
              <span className="rounded bg-panel-2 px-1.5 py-0.2 font-mono text-[10px] text-muted">
                {subsTotal}
              </span>
            </TabsTrigger>
            <TabsTrigger value="callers" className="tabular-nums">
              Callers
              <span className="rounded bg-panel-2 px-1.5 py-0.2 font-mono text-[10px] text-muted">
                {callers.length}
              </span>
            </TabsTrigger>
            <TabsTrigger value="cameras" className="tabular-nums">
              Cameras
              <span className="rounded bg-panel-2 px-1.5 py-0.2 font-mono text-[10px] text-muted">
                {tabs.length}
              </span>
            </TabsTrigger>
          </TabsList>

          <TabsContent value="subscriptions" className="space-y-3">
            {/* Push streams section */}
            <div className="space-y-2">
              <div className="flex items-center justify-between text-[10.5px] font-semibold uppercase tracking-wider text-muted">
                <span className="inline-flex items-center gap-1.5 text-push">
                  <Radio className="h-3 w-3" />
                  Push Streams · {push.length}
                </span>
                {!config.pushEnabled && <span className="text-danger">disabled</span>}
              </div>

              {push.length === 0 ? (
                <div className="rounded-lg border border-dashed border-line px-3 py-3 text-center text-[11px] text-muted">
                  No active <code className="font-mono text-fg">events/stream</code> subscribers.
                </div>
              ) : (
                <div className="space-y-2">
                  {push.map((stream) => (
                    <PushStreamRow
                      key={stream.streamId}
                      stream={stream}
                      nowMs={nowMs}
                      heartbeatSeq={
                        lastPulse?.channel === 'heartbeat' && lastPulse.ref === stream.streamId
                          ? lastPulse.seq
                          : 0
                      }
                      onDrop={onDropPush}
                      onRevoke={onRevokePush}
                    />
                  ))}
                </div>
              )}
            </div>

            {/* Pollers section */}
            <div className="space-y-2">
              <div className="flex items-center justify-between text-[10.5px] font-semibold uppercase tracking-wider text-muted">
                <span className="inline-flex items-center gap-1.5 text-poll">
                  <RefreshCw className="h-3 w-3" />
                  Pollers · {pollers.length}
                </span>
                {!config.pollEnabled && <span className="text-danger">disabled</span>}
              </div>

              {pollers.length === 0 ? (
                <div className="rounded-lg border border-dashed border-line px-3 py-3 text-center text-[11px] text-muted">
                  No active <code className="font-mono text-fg">events/poll</code> clients.
                </div>
              ) : (
                <div className="space-y-2">
                  {pollers.map((poller) => (
                    <PollerRow
                      key={poller.pollerId}
                      poller={poller}
                      nowMs={nowMs}
                      onRevoke={onRevokePoll}
                    />
                  ))}
                </div>
              )}
            </div>
          </TabsContent>

          <TabsContent value="callers" className="space-y-2.5">
            <p className="text-[11px] leading-relaxed text-muted">
              Stateless MCP has no sessions. Requests are grouped by the client identity sent with each
              request (2026-07-28 <code className="font-mono text-fg">_meta</code>) or at{' '}
              <code className="font-mono text-fg">initialize</code> (2025).
            </p>
            {callers.length === 0 ? (
              <EmptyState
                icon={<Users className="h-5 w-5" />}
                title="No MCP requests yet"
                description="Call server/discover, tools/call capture, or connect an MCP client to see it here."
              />
            ) : (
              <div className="space-y-2">
                {callers.map((caller) => (
                  <CallerRow key={caller.client.key} caller={caller} nowMs={nowMs} />
                ))}
              </div>
            )}
          </TabsContent>

          <TabsContent value="cameras" className="space-y-2">
            {tabs.length === 0 ? (
              <EmptyState
                icon={<Camera className="h-5 w-5" />}
                title="No browser tabs connected"
                description="Waiting for the SSE camera feed to register this tab."
              />
            ) : (
              tabs.map((tab) => (
                <CameraTabRow
                  key={tab.tabId}
                  tab={tab}
                  isCurrentTab={tab.tabId === currentTabId}
                  nowMs={nowMs}
                  onMakePrimary={onMakePrimary}
                />
              ))
            )}
          </TabsContent>
        </Tabs>
      </CardContent>
    </Card>
  );
}

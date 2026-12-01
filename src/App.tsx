import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Activity, Sparkles } from 'lucide-react';
import { Toaster } from 'sonner';
import { TooltipProvider } from '@/components/ui/tooltip';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { TopBar } from '@/components/layout/TopBar';
import { ConnectPanel } from '@/components/layout/ConnectPanel';
import { CameraStage } from '@/components/stage/CameraStage';
import { FireEventPanel } from '@/components/events/FireEventPanel';
import { EventLog } from '@/components/events/EventLog';
import { ClientsPanel } from '@/components/clients/ClientsPanel';
import { ActivityFeed } from '@/components/activity/ActivityFeed';
import { useCamera } from '@/hooks/useCamera';
import { useCaptureResponder } from '@/hooks/useCaptureResponder';
import { isMockModeEnabled, useAppConfig, useFeed, type CaptureCommand } from '@/lib/feed';
import { useUserId } from '@/lib/user';
import { useNow } from '@/lib/useNow';
import { useTheme } from '@/lib/theme';
import { buildMcpUrl, type ConnectSnippet } from '@/lib/commands';
import { cn } from '@/lib/utils';

export function App() {
  const { theme, toggleTheme } = useTheme();
  const nowMs = useNow(1000);
  const mockMode = useMemo(() => isMockModeEnabled(), []);
  const config = useAppConfig(mockMode);
  const { user, setUser } = useUserId(config.mcpHostConfigured);

  const camera = useCamera();
  const captureHandlerRef = useRef<(cmd: CaptureCommand) => void>(() => {});
  const onCapture = useCallback((cmd: CaptureCommand) => {
    captureHandlerRef.current(cmd);
  }, []);

  const feed = useFeed(user, mockMode, onCapture);

  const responder = useCaptureResponder({
    user,
    mockMode: feed.mockMode,
    grabFrame: camera.grabFrame,
  });

  useEffect(() => {
    captureHandlerRef.current = responder.handleCaptureCommand;
  }, [responder.handleCaptureCommand]);

  // Report camera metadata to server whenever it changes
  const reportStatus = feed.actions.reportTabStatus;
  useEffect(() => {
    if (!feed.connected) return;
    void reportStatus({
      frozen: camera.frozen,
      deviceLabel: camera.activeDeviceLabel || undefined,
      width: camera.dimensions?.width,
      height: camera.dimensions?.height,
    });
  }, [
    feed.connected,
    reportStatus,
    camera.frozen,
    camera.activeDeviceLabel,
    camera.dimensions?.width,
    camera.dimensions?.height,
  ]);

  // Keyboard shortcut: F to Freeze / Unfreeze
  const cameraStatus = camera.status;
  const toggleFreeze = camera.toggleFreeze;
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key.toLowerCase() !== 'f') return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      if (cameraStatus === 'ready') {
        e.preventDefault();
        toggleFreeze();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [cameraStatus, toggleFreeze]);

  // ConnectPanel visibility: auto-expanded when state loaded and no clients yet, unless user toggled
  const [connectOverride, setConnectOverride] = useState<boolean | null>(null);
  const [connectTab, setConnectTab] = useState<ConnectSnippet['id']>('uvx');

  const hasClients = Boolean(
    feed.state &&
      (feed.state.push.length > 0 ||
        feed.state.pollers.length > 0 ||
        feed.state.callers.length > 0),
  );
  const connectOpen = connectOverride ?? (feed.state !== null && !hasClients);

  const [logView, setLogView] = useState<'events' | 'activity'>('events');

  const mcpUrl = useMemo(
    () =>
      buildMcpUrl({
        mcpHost: config.mcpHost || undefined,
        origin: typeof window !== 'undefined' ? window.location.origin : undefined,
        mcpPath: config.mcpPath,
        user,
      }),
    [config.mcpHost, config.mcpPath, user],
  );

  const currentTab = feed.state?.tabs.find((t) => t.tabId === feed.tabId);
  const isPrimary = currentTab ? currentTab.primary : true;

  const openSubscribeHelp = () => {
    setConnectTab('config-yaml');
    setConnectOverride(true);
  };

  return (
    <TooltipProvider delayDuration={250}>
      <div className="min-h-screen bg-bg text-fg">
        <TopBar
          config={config}
          state={feed.state}
          user={user}
          onChangeUser={setUser}
          connected={feed.connected}
          mockMode={feed.mockMode}
          connectOpen={connectOpen}
          onToggleConnect={() => setConnectOverride((prev) => !(prev ?? connectOpen))}
          theme={theme}
          onToggleTheme={toggleTheme}
        />

        {connectOpen && (
          <ConnectPanel
            mcpUrl={mcpUrl}
            defaultTab={connectTab}
            onClose={() => setConnectOverride(false)}
          />
        )}

        <main className="mx-auto max-w-[1440px] px-4 py-4">
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-12 lg:items-start">
            {/* Left column: Camera Stage + Fire Event */}
            <div className="space-y-4 lg:col-span-7">
              <CameraStage
                videoRef={camera.videoRef}
                devices={camera.devices}
                deviceId={camera.deviceId}
                onSelectDevice={camera.setDeviceId}
                activeDeviceLabel={camera.activeDeviceLabel}
                status={camera.status}
                errorMessage={camera.errorMessage}
                dimensions={camera.dimensions}
                mirrored={camera.mirrored}
                onToggleMirror={camera.toggleMirror}
                frozen={camera.frozen}
                frozenFrame={camera.frozenFrame}
                onToggleFreeze={camera.toggleFreeze}
                grabFrame={camera.grabFrame}
                onRetry={camera.retry}
                isPrimary={isPrimary}
                onMakePrimary={
                  !isPrimary ? () => void feed.actions.setPrimaryTab(feed.tabId) : undefined
                }
                shutterCount={responder.shutterCount}
                activeNotice={responder.activeNotice}
              />

              <FireEventPanel
                state={feed.state}
                cameraReady={camera.status === 'ready'}
                frozenFrame={camera.frozenFrame}
                grabFrame={camera.grabFrame}
                onFireEvent={feed.actions.fireEvent}
                onUpdateConfig={feed.actions.updateEventsConfig}
                onOpenSubscribeHelp={openSubscribeHelp}
              />
            </div>

            {/* Right column: Clients + Event/Activity Log */}
            <div className="space-y-4 lg:col-span-5">
              <ClientsPanel
                state={feed.state}
                currentTabId={feed.tabId}
                nowMs={nowMs}
                lastPulse={feed.lastPulse}
                onDropPush={feed.actions.dropPush}
                onRevokePush={feed.actions.revokePush}
                onRevokePoll={feed.actions.revokePoll}
                onMakePrimary={feed.actions.setPrimaryTab}
                onUpdateConfig={feed.actions.updateEventsConfig}
              />

              <Card>
                <CardHeader>
                  <div className="flex items-center gap-2">
                    {logView === 'events' ? (
                      <Sparkles className="h-3.5 w-3.5 text-event" />
                    ) : (
                      <Activity className="h-3.5 w-3.5 text-call" />
                    )}
                    <CardTitle>
                      {logView === 'events'
                        ? `Event Log · ${feed.state?.events.length ?? 0}`
                        : `Activity · ${feed.state?.activity.length ?? 0}`}
                    </CardTitle>
                  </div>

                  <div className="inline-flex rounded-lg border border-line bg-panel-2/70 p-0.5 text-[11px]">
                    <button
                      type="button"
                      onClick={() => setLogView('events')}
                      className={cn(
                        'rounded-md px-2.5 py-0.5 font-medium transition-colors cursor-pointer',
                        logView === 'events' ? 'bg-panel text-fg shadow-xs' : 'text-muted hover:text-fg',
                      )}
                    >
                      Events
                    </button>
                    <button
                      type="button"
                      onClick={() => setLogView('activity')}
                      className={cn(
                        'rounded-md px-2.5 py-0.5 font-medium transition-colors cursor-pointer',
                        logView === 'activity' ? 'bg-panel text-fg shadow-xs' : 'text-muted hover:text-fg',
                      )}
                    >
                      Activity
                    </button>
                  </div>
                </CardHeader>

                <CardContent className="max-h-[480px] overflow-y-auto">
                  {logView === 'events' ? (
                    <EventLog events={feed.state?.events ?? []} />
                  ) : (
                    <ActivityFeed
                      entries={feed.state?.activity ?? []}
                      onClear={feed.actions.clearActivity}
                    />
                  )}
                </CardContent>
              </Card>
            </div>
          </div>
        </main>
      </div>

      <Toaster theme={theme} position="bottom-right" richColors closeButton />
    </TooltipProvider>
  );
}

export default App;

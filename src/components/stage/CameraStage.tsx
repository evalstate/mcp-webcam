import { useState, type RefObject } from 'react';
import { CameraOff, RefreshCw, ShieldAlert } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import type { ActiveCaptureNotice } from '@/hooks/useCaptureResponder';
import type { CameraDevice, CameraStatus, CapturedFrame } from '@/hooks/useCamera';
import { captureScreen } from '@/utils/screenCapture';
import { StageHud } from './StageHud';
import { StageToolbar } from './StageToolbar';
import { ScreenTestDialog } from './ScreenTestDialog';
import { formatBytes } from '@/lib/format';
import { cn } from '@/lib/utils';

export function CameraStage({
  videoRef,
  devices,
  deviceId,
  onSelectDevice,
  activeDeviceLabel,
  status,
  errorMessage,
  dimensions,
  mirrored,
  onToggleMirror,
  frozen,
  frozenFrame,
  onToggleFreeze,
  grabFrame,
  onRetry,
  isPrimary,
  onMakePrimary,
  shutterCount,
  activeNotice,
}: {
  videoRef: RefObject<HTMLVideoElement | null>;
  devices: CameraDevice[];
  deviceId: string;
  onSelectDevice: (id: string) => void;
  activeDeviceLabel: string;
  status: CameraStatus;
  errorMessage: string | null;
  dimensions: { width: number; height: number } | null;
  mirrored: boolean;
  onToggleMirror: () => void;
  frozen: boolean;
  frozenFrame: CapturedFrame | null;
  onToggleFreeze: () => void;
  grabFrame: () => CapturedFrame | null;
  onRetry: () => void;
  isPrimary: boolean;
  onMakePrimary?: () => void;
  shutterCount: number;
  activeNotice: ActiveCaptureNotice | null;
}) {
  const [preview, setPreview] = useState<{ title: string; subtitle: string; url: string } | null>(null);
  const [testingScreen, setTestingScreen] = useState(false);

  const handleTestSnapshot = () => {
    const frame = grabFrame();
    if (!frame) {
      toast.error('Camera is not ready yet');
      return;
    }
    const approxBytes = Math.round((frame.dataUrl.length * 3) / 4);
    setPreview({
      title: frame.frozen ? 'Frozen Frame Preview' : 'Local Snapshot Preview',
      subtitle: `${frame.width}×${frame.height} · JPEG · ~${formatBytes(approxBytes)} (local only)`,
      url: frame.dataUrl,
    });
  };

  const handleTestScreen = async () => {
    setTestingScreen(true);
    try {
      const dataUrl = await captureScreen();
      const approxBytes = Math.round((dataUrl.length * 3) / 4);
      setPreview({
        title: 'Screen Capture Test',
        subtitle: `PNG · ~${formatBytes(approxBytes)} (local only, not posted)`,
        url: dataUrl,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Screen capture cancelled';
      toast.error(msg);
    } finally {
      setTestingScreen(false);
    }
  };

  const ready = status === 'ready';

  return (
    <Card className="overflow-hidden">
      <div className="relative aspect-video w-full overflow-hidden bg-zinc-950">
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted
          className={cn(
            'h-full w-full object-cover',
            mirrored && '-scale-x-100',
            (!ready || frozen) && 'invisible',
          )}
        />

        {frozenFrame && (
          <img
            src={frozenFrame.dataUrl}
            alt="Frozen webcam frame"
            className="absolute inset-0 h-full w-full object-cover"
          />
        )}

        {shutterCount > 0 && (
          <div
            key={shutterCount}
            className="animate-shutter pointer-events-none absolute inset-0 z-20 bg-white"
          />
        )}

        {!ready && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 p-6 text-center">
            {status === 'initializing' ? (
              <>
                <div className="h-8 w-8 animate-spin rounded-full border-2 border-zinc-700 border-t-push" />
                <div className="text-xs font-medium text-zinc-300">Initializing camera…</div>
              </>
            ) : (
              <>
                <div className="flex h-11 w-11 items-center justify-center rounded-full border border-zinc-800 bg-zinc-900 text-muted">
                  {status === 'denied' ? (
                    <ShieldAlert className="h-5 w-5 text-event" />
                  ) : (
                    <CameraOff className="h-5 w-5 text-danger" />
                  )}
                </div>
                <div className="space-y-1">
                  <div className="text-sm font-medium text-zinc-100">
                    {status === 'denied'
                      ? 'Camera Permission Required'
                      : status === 'not-found'
                        ? 'No Camera Detected'
                        : 'Camera Unavailable'}
                  </div>
                  <p className="max-w-md text-xs leading-relaxed text-zinc-400">
                    {errorMessage}
                  </p>
                  {status === 'denied' && (
                    <p className="text-[11px] text-zinc-500">
                      Click the camera icon in your browser address bar, allow access for this site, then click Retry.
                    </p>
                  )}
                </div>
                <Button variant="secondary" size="sm" onClick={onRetry}>
                  <RefreshCw className="h-3.5 w-3.5" />
                  Retry camera
                </Button>
              </>
            )}
          </div>
        )}

        <StageHud
          frozen={frozen}
          ready={ready}
          deviceLabel={activeDeviceLabel}
          dimensions={dimensions}
          isPrimary={isPrimary}
          onMakePrimary={onMakePrimary}
          activeNotice={activeNotice}
        />
      </div>

      <StageToolbar
        devices={devices}
        deviceId={deviceId}
        onSelectDevice={onSelectDevice}
        ready={ready}
        frozen={frozen}
        onToggleFreeze={onToggleFreeze}
        mirrored={mirrored}
        onToggleMirror={onToggleMirror}
        onTestSnapshot={handleTestSnapshot}
        onTestScreen={() => void handleTestScreen()}
        testingScreen={testingScreen}
      />

      <ScreenTestDialog
        open={Boolean(preview)}
        title={preview?.title ?? ''}
        subtitle={preview?.subtitle}
        imageUrl={preview?.url ?? null}
        onClose={() => setPreview(null)}
      />
    </Card>
  );
}

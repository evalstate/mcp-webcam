import { Camera, FlipHorizontal2, Monitor, Play, Snowflake } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Kbd } from '@/components/ui/kbd';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import type { CameraDevice } from '@/hooks/useCamera';
import { DeviceSelect } from './DeviceSelect';

export function StageToolbar({
  devices,
  deviceId,
  onSelectDevice,
  ready,
  frozen,
  onToggleFreeze,
  mirrored,
  onToggleMirror,
  onTestSnapshot,
  onTestScreen,
  testingScreen,
}: {
  devices: CameraDevice[];
  deviceId: string;
  onSelectDevice: (id: string) => void;
  ready: boolean;
  frozen: boolean;
  onToggleFreeze: () => void;
  mirrored: boolean;
  onToggleMirror: () => void;
  onTestSnapshot: () => void;
  onTestScreen: () => void;
  testingScreen: boolean;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line bg-panel px-3 py-2.5">
      <div className="flex flex-wrap items-center gap-2">
        <DeviceSelect
          devices={devices}
          value={deviceId}
          onChange={onSelectDevice}
          disabled={devices.length <= 1}
        />

        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant={frozen ? 'accent' : 'secondary'}
              size="default"
              onClick={onToggleFreeze}
              disabled={!ready}
            >
              {frozen ? <Play className="h-3.5 w-3.5" /> : <Snowflake className="h-3.5 w-3.5" />}
              <span>{frozen ? 'Unfreeze' : 'Freeze'}</span>
              <Kbd className={frozen ? 'border-zinc-900/30 bg-zinc-950/15 text-zinc-950' : ''}>F</Kbd>
            </Button>
          </TooltipTrigger>
          <TooltipContent>Freeze current frame for inspection or firing (shortcut: F)</TooltipContent>
        </Tooltip>

        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant={mirrored ? 'default' : 'outline'}
              size="icon"
              onClick={onToggleMirror}
              disabled={!ready}
              aria-label="Toggle horizontal mirror"
            >
              <FlipHorizontal2 className="h-3.5 w-3.5" />
            </Button>
          </TooltipTrigger>
          <TooltipContent>{mirrored ? 'Mirror: On' : 'Mirror: Off'}</TooltipContent>
        </Tooltip>
      </div>

      <div className="flex items-center gap-1.5">
        <Tooltip>
          <TooltipTrigger asChild>
            <Button variant="outline" size="default" onClick={onTestSnapshot} disabled={!ready}>
              <Camera className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Test snapshot</span>
            </Button>
          </TooltipTrigger>
          <TooltipContent>Preview local JPEG snapshot without sending to clients</TooltipContent>
        </Tooltip>

        <Tooltip>
          <TooltipTrigger asChild>
            <Button variant="outline" size="default" onClick={onTestScreen} disabled={testingScreen}>
              <Monitor className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">
                {testingScreen ? 'Capturing…' : 'Test screen'}
              </span>
            </Button>
          </TooltipTrigger>
          <TooltipContent>Test browser screen capture locally (nothing is posted)</TooltipContent>
        </Tooltip>
      </div>
    </div>
  );
}

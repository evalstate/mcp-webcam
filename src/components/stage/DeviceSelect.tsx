import { Camera } from 'lucide-react';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import type { CameraDevice } from '@/hooks/useCamera';

export function DeviceSelect({
  devices,
  value,
  onChange,
  disabled,
}: {
  devices: CameraDevice[];
  value: string;
  onChange: (deviceId: string) => void;
  disabled?: boolean;
}) {
  if (devices.length === 0) {
    return (
      <div className="flex h-8 items-center gap-1.5 rounded-lg border border-line bg-panel-2/60 px-2.5 text-xs text-muted">
        <Camera className="h-3.5 w-3.5 shrink-0" />
        <span className="truncate">Default camera</span>
      </div>
    );
  }

  const effectiveValue = devices.some((d) => d.deviceId === value)
    ? value
    : devices[0]?.deviceId ?? '';

  return (
    <Select value={effectiveValue} onValueChange={onChange} disabled={disabled}>
      <SelectTrigger className="max-w-[230px]" aria-label="Select camera device">
        <div className="flex items-center gap-1.5 truncate">
          <Camera className="h-3.5 w-3.5 shrink-0 text-muted" />
          <SelectValue placeholder="Select camera" />
        </div>
      </SelectTrigger>
      <SelectContent>
        {devices.map((d) => (
          <SelectItem key={d.deviceId} value={d.deviceId}>
            {d.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

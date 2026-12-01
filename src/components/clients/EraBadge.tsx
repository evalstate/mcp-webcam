import type { Era } from '../../../shared/api-types';
import { Badge } from '@/components/ui/badge';

export function EraBadge({
  era,
  protocolVersion,
}: {
  era: Era;
  protocolVersion?: string;
}) {
  if (era === 'modern') {
    return (
      <Badge variant="push" className="font-mono text-[10px]">
        {protocolVersion ?? '2026-07-28'}
      </Badge>
    );
  }
  return (
    <Badge variant="muted" className="font-mono text-[10px]">
      {protocolVersion ?? '2025-11-25'} legacy
    </Badge>
  );
}

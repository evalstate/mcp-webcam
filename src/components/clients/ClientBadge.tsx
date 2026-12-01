import type { ClientIdentity } from '../../../shared/api-types';
import { Badge } from '@/components/ui/badge';
import { formatClientName } from '@/lib/format';

export function ClientBadge({ client }: { client: ClientIdentity }) {
  const label = formatClientName(client);
  return (
    <span className="inline-flex items-center gap-1.5 min-w-0">
      <span className="truncate text-xs font-medium text-fg" title={label}>
        {label}
      </span>
      {client.source === 'inferred' && (
        <Badge variant="outline" className="text-[9.5px] px-1 py-0">
          inferred
        </Badge>
      )}
    </span>
  );
}

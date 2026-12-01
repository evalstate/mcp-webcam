import * as React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '@/lib/utils';

const badgeVariants = cva(
  'inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11px] font-medium leading-none whitespace-nowrap',
  {
    variants: {
      variant: {
        default: 'border-line bg-panel-2 text-fg',
        muted: 'border-line bg-panel-2/60 text-muted',
        push: 'border-push/30 bg-push/12 text-push',
        poll: 'border-poll/30 bg-poll/12 text-poll',
        call: 'border-call/30 bg-call/12 text-call',
        event: 'border-event/35 bg-event/12 text-event',
        live: 'border-live/35 bg-live/15 text-live',
        danger: 'border-danger/35 bg-danger/15 text-danger',
        outline: 'border-line bg-transparent text-muted',
      },
    },
    defaultVariants: {
      variant: 'default',
    },
  },
);

export interface BadgeProps
  extends React.HTMLAttributes<HTMLSpanElement>,
    VariantProps<typeof badgeVariants> {}

export function Badge({ className, variant, ...props }: BadgeProps) {
  return <span className={cn(badgeVariants({ variant }), className)} {...props} />;
}

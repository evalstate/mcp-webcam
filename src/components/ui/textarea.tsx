import * as React from 'react';
import { cn } from '@/lib/utils';

export const Textarea = React.forwardRef<
  HTMLTextAreaElement,
  React.TextareaHTMLAttributes<HTMLTextAreaElement>
>(({ className, ...props }, ref) => (
  <textarea
    ref={ref}
    className={cn(
      'flex min-h-[72px] w-full rounded-lg border border-line bg-panel-2/70 px-3 py-2 text-[13px] leading-relaxed text-fg placeholder:text-muted-2 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-event/40 focus-visible:border-line-strong disabled:cursor-not-allowed disabled:opacity-50 resize-y',
      className,
    )}
    {...props}
  />
));
Textarea.displayName = 'Textarea';

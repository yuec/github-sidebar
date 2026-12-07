import * as React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '@/lib/utils';

const badgeVariants = cva(
  'inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium whitespace-nowrap transition-colors',
  {
    variants: {
      variant: {
        default: 'border-transparent bg-primary text-primary-foreground',
        secondary: 'border-transparent bg-secondary text-secondary-foreground',
        destructive: 'border-red-500/20 bg-red-500/10 text-red-700 dark:text-red-300 dark:bg-red-500/18 dark:border-red-500/30',
        outline: 'text-foreground border-border bg-background',
        success: 'border-emerald-500/20 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 dark:bg-emerald-500/18 dark:border-emerald-500/30',
        warning: 'border-amber-500/25 bg-amber-500/12 text-amber-700 dark:text-amber-300 dark:bg-amber-500/18 dark:border-amber-500/30',
        purple: 'border-violet-500/20 bg-violet-500/10 text-violet-700 dark:text-violet-300 dark:bg-violet-500/18 dark:border-violet-500/30',
        info: 'border-blue-500/20 bg-blue-500/10 text-blue-700 dark:text-blue-300 dark:bg-blue-500/18 dark:border-blue-500/30',
      },
    },
    defaultVariants: {
      variant: 'default',
    },
  }
);

export interface BadgeProps
  extends React.HTMLAttributes<HTMLDivElement>,
    VariantProps<typeof badgeVariants> {}

function Badge({ className, variant, ...props }: BadgeProps) {
  return <div className={cn(badgeVariants({ variant }), className)} {...props} />;
}

export { Badge, badgeVariants };

import * as React from 'react';
import * as TabsPrimitive from '@radix-ui/react-tabs';
import { cn } from '../../lib/classNames';
import './ui.css';

const Tabs = TabsPrimitive.Root;

/**
 * The two switches (docs/DESIGN.md "Switches"): `segmented` (the default) for
 * a different view of the same thing, `scope` for the same list narrowed by
 * source or collection. Sizes: 32px, or 36px when it is the page's main control.
 */
type TabsListProps = React.ComponentPropsWithoutRef<typeof TabsPrimitive.List> & {
  variant?: 'segmented' | 'scope' | undefined;
  size?: 'default' | 'main' | undefined;
};
const TabsList = React.forwardRef<React.ElementRef<typeof TabsPrimitive.List>, TabsListProps>(
  ({ className, variant = 'segmented', size = 'default', ...props }, ref) => (
    <TabsPrimitive.List
      ref={ref}
      className={cn(
        'brief-ui-tabs-list',
        variant === 'scope' ? 'brief-ui-tabs-list--scope' : 'brief-segmented',
        size === 'main' ? 'brief-segmented--main' : '',
        className,
      )}
      {...props}
    />
  ),
);
TabsList.displayName = 'TabsList';

const TabsTrigger = React.forwardRef<
  React.ElementRef<typeof TabsPrimitive.Trigger>,
  React.ComponentPropsWithoutRef<typeof TabsPrimitive.Trigger>
>(({ className, ...props }, ref) => (
  <TabsPrimitive.Trigger ref={ref} className={cn('brief-ui-tabs-trigger', className)} {...props} />
));
TabsTrigger.displayName = 'TabsTrigger';

const TabsContent = React.forwardRef<
  React.ElementRef<typeof TabsPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof TabsPrimitive.Content>
>(({ className, ...props }, ref) => (
  <TabsPrimitive.Content ref={ref} className={cn('brief-ui-tabs-content', className)} {...props} />
));
TabsContent.displayName = 'TabsContent';

export { Tabs, TabsList, TabsTrigger, TabsContent };

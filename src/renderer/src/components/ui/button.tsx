import * as React from 'react';
import { Slot } from '@radix-ui/react-slot';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '../../lib/classNames';
import './ui.css';

const buttonVariants = cva('brief-ui-button', {
  variants: {
    variant: {
      default: '',
      secondary: 'brief-ui-button--secondary',
      ghost: 'brief-ui-button--ghost',
    },
    size: {
      /** 36px: forms, dialogs and page actions. */
      default: '',
      /** 32px: toolbars, rows, rails and Settings app rows. */
      compact: 'brief-ui-button--compact',
      icon: 'brief-ui-button--icon',
    },
  },
  defaultVariants: { variant: 'default', size: 'default' },
});

type ButtonProps = React.ButtonHTMLAttributes<HTMLButtonElement> &
  VariantProps<typeof buttonVariants> & {
    asChild?: boolean;
    /**
     * Why the action is unavailable. The button stays focusable so the reason is reachable: it gets `aria-disabled`,
     * announces the reason and ignores click activation. Use `disabled` instead when no reason needs to be reachable.
     * Not for Radix triggers (`asChild` inside a trigger): they open on pointerdown and keydown, which this does not
     * block.
     */
    unavailableReason?: string | undefined;
  };

const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, asChild = false, type, unavailableReason, onClick, ...props }, ref) => {
    const Component = asChild ? Slot : 'button';
    const unavailable = Boolean(unavailableReason);
    return (
      <Component
        className={cn(buttonVariants({ variant, size }), unavailable && 'brief-ui-button--unavailable', className)}
        ref={ref}
        type={asChild ? undefined : (type ?? 'button')}
        {...props}
        // After the caller's props, so a forwarded aria-disabled cannot cancel the unavailable state.
        {...(unavailable
          ? { 'aria-disabled': true, 'aria-description': props['aria-description'] ?? unavailableReason }
          : {})}
        onClick={
          unavailable
            ? (event: React.MouseEvent<HTMLButtonElement>) => {
                event.preventDefault();
              }
            : onClick
        }
      />
    );
  },
);
Button.displayName = 'Button';

export type IconButtonProps = Omit<ButtonProps, 'asChild' | 'size' | 'aria-label' | 'aria-labelledby' | 'children'> & {
  label: string;
  /** `inline` is a 20px-wide, 36px-tall action inside a chip or a line of text, on every pointer. */
  size?: 'default' | 'compact' | 'small' | 'inline' | undefined;
  children: React.ReactNode;
};

const IconButton = React.forwardRef<HTMLButtonElement, IconButtonProps>(
  ({ label, size = 'default', variant = 'ghost', className, ...props }, ref) => (
    <Button
      {...props}
      ref={ref}
      aria-label={label}
      variant={variant}
      size={size === 'default' ? 'icon' : size === 'compact' ? 'compact' : 'default'}
      className={cn(
        'brief-ui-icon-button',
        size === 'compact' && 'brief-ui-button--icon',
        size === 'small' && 'brief-ui-button--small-icon',
        size === 'inline' && 'brief-ui-button--inline',
        className,
      )}
    />
  ),
);
IconButton.displayName = 'IconButton';

export interface InlineActionProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  /** `brand` (default) follows the region's tone, red unless the region sets the link tone; `link` is always Answer Blue. */
  tone?: 'brand' | 'link';
  /** `inherit` (default) keeps the surrounding type; `small` uses Small type. */
  size?: 'inherit' | 'small';
  /** Weight 700. */
  strong?: boolean;
}

/** Inline action, not navigation. Tone, size and weight are props; regions set the tone through CSS (docs/DESIGN.md "Buttons"). */
const InlineAction = React.forwardRef<HTMLButtonElement, InlineActionProps>(
  ({ className, type = 'button', tone = 'brand', size = 'inherit', strong = false, ...props }, ref) => (
    <button
      {...props}
      ref={ref}
      type={type}
      className={cn(
        'linklike',
        tone === 'link' && 'linklike--link',
        size === 'small' && 'linklike--small',
        strong && 'linklike--strong',
        className,
      )}
    />
  ),
);
InlineAction.displayName = 'InlineAction';

export { Button, IconButton, InlineAction, buttonVariants };

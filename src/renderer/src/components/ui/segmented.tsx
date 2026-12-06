/**
 * Segmented (docs/DESIGN.md "Switches"): a different view of the same thing,
 * such as Search / Ask, Topic / Files, People / Services / All or the theme.
 * A group of pressed buttons; for panels with their own content use the Radix
 * Tabs in ./tabs.tsx, which share this look.
 */
import { cn } from '../../lib/classNames';
import './ui.css';

export interface SegmentedOption<T extends string> {
  value: T;
  label: React.ReactNode;
  testId?: string | undefined;
  disabled?: boolean | undefined;
}

export function Segmented<T extends string>({
  label,
  options,
  value,
  onChange,
  size = 'default',
  className,
  testId,
  activateSelected = false,
}: {
  /** The group's accessible name. */
  label: string;
  options: ReadonlyArray<SegmentedOption<T>>;
  value: T;
  onChange(value: T): void;
  size?: 'default' | 'main' | undefined;
  className?: string | undefined;
  testId?: string | undefined;
  /** Preference controls can explicitly choose the inherited current value. */
  activateSelected?: boolean;
}): JSX.Element {
  return (
    <div
      role="group"
      aria-label={label}
      data-testid={testId}
      className={cn('brief-segmented', size === 'main' ? 'brief-segmented--main' : '', className)}
    >
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          className="brief-segmented__option"
          aria-pressed={option.value === value}
          disabled={option.disabled}
          data-testid={option.testId}
          onClick={() => {
            if (activateSelected || option.value !== value) onChange(option.value);
          }}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

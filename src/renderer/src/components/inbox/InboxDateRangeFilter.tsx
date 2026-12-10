import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import {
  DEFAULT_INBOX_DATE_RANGE,
  INBOX_DATE_PRESETS,
  inboxDateRangeLabel,
  parseInboxCustomMonths,
  type InboxDateRange,
} from '../../../../shared/web/inboxDateRange';
import { Button } from '../ui/button';
import { FormField } from '../ui/form-field';
import { Icon } from '../ui/Icon';
import { Popover, PopoverContent, PopoverTrigger } from '../ui/popover';

export function InboxDateRangeFilter({
  range,
  onChoose,
  defaultRange = DEFAULT_INBOX_DATE_RANGE,
}: {
  defaultRange?: '14-days' | '30-days';
  range: InboxDateRange;
  onChoose(range: InboxDateRange): void;
}): JSX.Element {
  const [open, setOpen] = useState(false);
  const [custom, setCustom] = useState(false);
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const fieldId = useId();
  const label = inboxDateRangeLabel(range);

  useEffect(() => {
    if (custom) input.current?.focus();
  }, [custom]);

  const choose = (next: InboxDateRange): void => {
    onChoose(next);
    setOpen(false);
    setCustom(false);
  };
  const apply = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const months = parseInboxCustomMonths(value);
    if (months === null) {
      setError('Enter a positive whole number of months.');
      input.current?.focus();
      return;
    }
    choose({ months });
  };

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        setCustom(false);
      }}
    >
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="compact"
          className={`brief-inbox__source-trigger brief-inbox__filter${range !== defaultRange ? ' brief-inbox__filter--active' : ''}`}
          aria-label={`Date range: ${label}`}
          data-testid="inbox-date-range"
        >
          <Icon name="calendar_today" size={16} />
          <span className="brief-inbox__source-text">{label}</span>
          <Icon name={open ? 'expand_less' : 'expand_more'} size={16} />
        </Button>
      </PopoverTrigger>
      <PopoverContent aria-label="Inbox date range" className="inbox-date-range">
        <div className="inbox-date-range__heading">View messages from</div>
        {INBOX_DATE_PRESETS.filter(([id]) => id !== '14-days' || defaultRange === '14-days').map(([preset, text]) => (
          <Button
            key={preset}
            variant="ghost"
            size="compact"
            className="inbox-date-range__option"
            aria-pressed={range === preset}
            onClick={() => choose(preset)}
          >
            <span className="inbox-date-range__mark">{range === preset ? <Icon name="check" size={16} /> : null}</span>
            {text}
          </Button>
        ))}
        <Button
          variant="ghost"
          size="compact"
          className="inbox-date-range__option"
          aria-expanded={custom}
          onClick={() => {
            setValue(typeof range === 'object' ? String(range.months) : '');
            setError(null);
            setCustom(!custom);
          }}
        >
          <span className="inbox-date-range__mark">
            {typeof range === 'object' ? <Icon name="check" size={16} /> : null}
          </span>
          Custom…
          <Icon name={custom ? 'expand_less' : 'chevron_right'} size={16} className="inbox-date-range__chevron" />
        </Button>
        {custom ? (
          <form className="inbox-date-range__custom" onSubmit={apply}>
            <FormField controlId={fieldId} label="Number of months" error={error}>
              {(attrs) => (
                <div className="inbox-date-range__input-row">
                  <input
                    {...attrs}
                    ref={input}
                    type="text"
                    inputMode="numeric"
                    value={value}
                    onChange={(event) => {
                      setValue(event.currentTarget.value);
                      setError(null);
                    }}
                  />
                  <Button size="compact" type="submit">
                    Apply
                  </Button>
                </div>
              )}
            </FormField>
          </form>
        ) : null}
      </PopoverContent>
    </Popover>
  );
}

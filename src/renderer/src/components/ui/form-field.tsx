import type { AriaAttributes, ReactNode } from 'react';
import { cn } from '../../lib/classNames';
import './ui.css';

export type FieldControlAttributes = Pick<AriaAttributes, 'aria-describedby' | 'aria-invalid' | 'aria-required'> & {
  id: string;
};

type FormFieldProps = {
  controlId: string;
  label: string;
  required?: boolean | undefined;
  description?: ReactNode;
  error?: string | null | undefined;
  describedBy?: string | undefined;
  className?: string | undefined;
  children: (attributes: FieldControlAttributes) => ReactNode;
};

/** Shared field structure. The caller retains the native control, events and validation. */
export function FormField({
  controlId,
  label,
  required = false,
  description,
  error,
  describedBy,
  className,
  children,
}: FormFieldProps): JSX.Element {
  const hasDescription = description != null && description !== false && description !== '';
  const requiredId = `${controlId}-required`;
  const descriptionId = `${controlId}-description`;
  const errorId = `${controlId}-error`;
  const ids = [
    ...new Set([
      ...(describedBy?.split(/\s+/).filter(Boolean) ?? []),
      ...(required ? [requiredId] : []),
      ...(hasDescription ? [descriptionId] : []),
      ...(error ? [errorId] : []),
    ]),
  ];
  return (
    <div className={cn('brief-ui-field', className)}>
      <div className="brief-ui-field__heading">
        <label htmlFor={controlId}>{label}</label>
        {required ? (
          <span id={requiredId} className="brief-ui-field__description">
            Required
          </span>
        ) : null}
      </div>
      {children({
        id: controlId,
        'aria-describedby': ids.length ? ids.join(' ') : undefined,
        'aria-invalid': error ? true : undefined,
        'aria-required': required ? true : undefined,
      })}
      {hasDescription ? (
        <p id={descriptionId} className="brief-ui-field__description">
          {description}
        </p>
      ) : null}
      {error ? (
        <p id={errorId} className="brief-ui-field__error" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}

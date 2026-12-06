/**
 * A rail control's name. The collapsed left navigation shows icons only, so each control shows the name of its wide
 * entry on pointer hover and on keyboard focus (left-navigation-layout "The left navigation collapses to an icon
 * rail"). The wide navigation shows the label itself and gets no tooltip.
 */
import { Tooltip, TooltipContent, TooltipTrigger } from '../ui/tooltip';

export function RailTip({
  label,
  show,
  children,
}: {
  label: string;
  show: boolean;
  children: JSX.Element;
}): JSX.Element {
  if (!show) return children;
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent side="right">{label}</TooltipContent>
    </Tooltip>
  );
}

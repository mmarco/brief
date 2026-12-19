import { createContext, useContext, forwardRef, type MouseEvent } from 'react';
import { createPath, Link, NavLink, useResolvedPath, type LinkProps, type NavLinkProps } from 'react-router-dom';
import { useOptionalNavigationHistory } from '../lib/navigationHistoryContext';
import type { NavigationIntent } from '../lib/navigationHistory';

function ordinaryLinkClick(event: MouseEvent<HTMLAnchorElement>, target?: string): boolean {
  return (
    event.defaultPrevented ||
    event.button !== 0 ||
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey ||
    event.altKey ||
    (target !== undefined && target !== '_self')
  );
}

export type NavigationLinkProps = LinkProps & { intent: NavigationIntent };
export type NavigationNavLinkProps = NavLinkProps & { intent: NavigationIntent };

export const NavigationLink = forwardRef<HTMLAnchorElement, NavigationLinkProps>(function NavigationLink(
  { intent, ...linkProps },
  ref,
) {
  const { onClick, to, state, replace, target, reloadDocument, download } = linkProps;
  const controller = useOptionalNavigationHistory();
  const resolved = useResolvedPath(to, linkProps.relative ? { relative: linkProps.relative } : {});
  const handleClick = (event: MouseEvent<HTMLAnchorElement>): void => {
    onClick?.(event);
    if (!controller || ordinaryLinkClick(event, target) || reloadDocument || (download != null && download !== false))
      return;
    event.preventDefault();
    controller.navigate(createPath(resolved), {
      intent: replace ? 'update' : intent,
      ...(state && typeof state === 'object' ? { state: state as Record<string, unknown> } : {}),
    });
  };
  return (
    <Link
      {...linkProps}
      reloadDocument={Boolean(reloadDocument || (download != null && download !== false))}
      onClick={handleClick}
      ref={ref}
    />
  );
});

export const NavigationNavLink = forwardRef<HTMLAnchorElement, NavigationNavLinkProps>(function NavigationNavLink(
  { intent, ...linkProps },
  ref,
) {
  const { onClick, to, state, replace, target, reloadDocument, download } = linkProps;
  const controller = useOptionalNavigationHistory();
  const resolved = useResolvedPath(to, linkProps.relative ? { relative: linkProps.relative } : {});
  const handleClick = (event: MouseEvent<HTMLAnchorElement>): void => {
    onClick?.(event);
    if (!controller || ordinaryLinkClick(event, target) || reloadDocument || (download != null && download !== false))
      return;
    event.preventDefault();
    controller.navigate(createPath(resolved), {
      intent: replace ? 'update' : intent,
      ...(state && typeof state === 'object' ? { state: state as Record<string, unknown> } : {}),
    });
  };
  return (
    <NavLink
      {...linkProps}
      reloadDocument={Boolean(reloadDocument || (download != null && download !== false))}
      onClick={handleClick}
      ref={ref}
    />
  );
});

type Origin = { source: string; accountLabel?: string | null | undefined; accountId?: string | null | undefined };
export const ContactOrigin = createContext<Origin | null>(null);
export function contactVisit(origin: Origin | null) {
  return origin?.accountId ? { replyOrigin: { source: origin.source, accountId: origin.accountId } } : {};
}

export const DrilldownLink = forwardRef<HTMLAnchorElement, LinkProps>(function DrilldownLink(props, ref) {
  const origin = useContext(ContactOrigin);
  const state =
    origin && typeof props.to === 'string' && props.to.startsWith('/contact/')
      ? { ...contactVisit(origin), ...(props.state as Record<string, unknown> | undefined) }
      : props.state;
  return <NavigationLink {...props} state={state} intent="drilldown" ref={ref} />;
});
export const RootLink = forwardRef<HTMLAnchorElement, LinkProps>(function RootLink(props, ref) {
  return <NavigationLink {...props} intent="root" ref={ref} />;
});
export const RootNavLink = forwardRef<HTMLAnchorElement, NavLinkProps>(function RootNavLink(props, ref) {
  return <NavigationNavLink {...props} intent="root" ref={ref} />;
});

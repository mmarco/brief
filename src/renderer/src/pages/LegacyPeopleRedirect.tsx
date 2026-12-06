import { Navigate, useLocation } from 'react-router-dom';
import { legacyPeopleRedirect } from './peopleLocation.js';

/** The earlier Attention rules and Groups addresses open their People tab (restructure-people-three-tabs D1). */
export function LegacyPeopleRedirect(): JSX.Element {
  const { pathname, search } = useLocation();
  return <Navigate replace to={legacyPeopleRedirect(pathname, new URLSearchParams(search)) ?? '/contacts'} />;
}

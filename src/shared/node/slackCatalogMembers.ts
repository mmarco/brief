/** Exact native identities only; malformed/partial arrays are unknown, never guessed from slugs. */
export function slackCatalogMembers(value: unknown): string[] | null {
  if (
    !Array.isArray(value) ||
    value.length > 1000 ||
    value.some((id) => typeof id !== 'string' || !/^[UWB][A-Z0-9]{1,63}$/.test(id))
  )
    return null;
  return [...new Set(value as string[])].sort();
}

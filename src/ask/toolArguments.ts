function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isNullSchema(value: unknown): boolean {
  return isRecord(value) && value['type'] === 'null';
}

function fieldType(field: unknown): unknown {
  if (!isRecord(field)) return undefined;

  const type = field['type'];
  if (Array.isArray(type)) {
    return type.length === 2 && type.includes('null') ? type.find((item) => item !== 'null') : undefined;
  }
  if (type !== undefined) return type;

  // The MCP server advertises nullable fields as a type union or an anyOf pair.
  const choices = field['anyOf'];
  if (!Array.isArray(choices) || choices.length !== 2 || !choices.some(isNullSchema)) return undefined;
  const nonNull: unknown = choices.find((choice) => !isNullSchema(choice));
  return isRecord(nonNull) ? nonNull['type'] : undefined;
}

function normalizeValue(value: unknown, type: unknown): unknown {
  if (typeof value !== 'string') return value;
  if (type === 'boolean' && (value === 'true' || value === 'false')) return value === 'true';
  if (type === 'integer' && /^-?(?:0|[1-9]\d*)$/.test(value)) {
    const integer = Number(value);
    if (Number.isSafeInteger(integer)) return integer;
  }
  return value;
}

/** Correct unambiguous scalar encodings before the MCP server validates the call. */
export function normalizeToolArguments(
  args: Record<string, unknown>,
  inputSchema: Record<string, unknown> | undefined,
): Record<string, unknown> {
  const properties = inputSchema?.['properties'];
  if (!isRecord(properties)) return args;
  return Object.fromEntries(
    Object.entries(args).map(([name, value]) => [
      name,
      Object.hasOwn(properties, name) ? normalizeValue(value, fieldType(properties[name])) : value,
    ]),
  );
}

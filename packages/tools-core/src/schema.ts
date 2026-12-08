/**
 * Validates tool arguments against the same JSON Schema the model was given, so
 * there is one description of each tool's input. Covers the subset the tools use:
 * type, enum, properties, required, additionalProperties: false, items,
 * minItems/maxItems, minLength/maxLength, minimum/maximum.
 */
export function validateArguments(schema: Record<string, unknown>, value: unknown): string[] {
  const errors: string[] = [];
  check(schema, value, '', errors);
  return errors;
}

function check(schema: Record<string, unknown>, value: unknown, path: string, errors: string[]): void {
  const label = path || 'arguments';
  const types = schema.type === undefined ? [] : Array.isArray(schema.type) ? schema.type : [schema.type];
  if (types.length > 0 && !types.some((type) => matchesType(type, value))) {
    errors.push(`${label} must be ${types.join(' or ')}.`);
    return;
  }

  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) {
    errors.push(`${label} must be one of: ${schema.enum.join(', ')}.`);
    return;
  }

  if (typeof value === 'string') {
    if (typeof schema.minLength === 'number' && value.length < schema.minLength) {
      errors.push(`${label} must be at least ${schema.minLength} characters.`);
    }
    if (typeof schema.maxLength === 'number' && value.length > schema.maxLength) {
      errors.push(`${label} must be at most ${schema.maxLength} characters.`);
    }
  }

  if (typeof value === 'number') {
    if (typeof schema.minimum === 'number' && value < schema.minimum) {
      errors.push(`${label} must be at least ${schema.minimum}.`);
    }
    if (typeof schema.maximum === 'number' && value > schema.maximum) {
      errors.push(`${label} must be at most ${schema.maximum}.`);
    }
  }

  if (Array.isArray(value)) {
    if (typeof schema.minItems === 'number' && value.length < schema.minItems) {
      errors.push(`${label} must have at least ${schema.minItems} items.`);
    }
    if (typeof schema.maxItems === 'number' && value.length > schema.maxItems) {
      errors.push(`${label} must have at most ${schema.maxItems} items.`);
    }
    if (isRecord(schema.items)) {
      value.forEach((item, index) => check(schema.items as Record<string, unknown>, item, `${path}[${index}]`, errors));
    }
  }

  if (isRecord(value)) {
    const properties = isRecord(schema.properties) ? schema.properties : {};
    const required = Array.isArray(schema.required) ? schema.required : [];
    for (const key of required) {
      if (typeof key === 'string' && value[key] === undefined) {
        errors.push(`${path ? `${path}.` : ''}${key} is required.`);
      }
    }
    for (const [key, child] of Object.entries(value)) {
      const childPath = path ? `${path}.${key}` : key;
      const childSchema = properties[key];
      if (isRecord(childSchema)) {
        if (child !== undefined) check(childSchema, child, childPath, errors);
      } else if (schema.additionalProperties === false) {
        errors.push(`${childPath} is not a known argument.`);
      }
    }
  }
}

function matchesType(type: unknown, value: unknown): boolean {
  switch (type) {
    case 'string':
      return typeof value === 'string';
    case 'number':
      return typeof value === 'number' && Number.isFinite(value);
    case 'integer':
      return typeof value === 'number' && Number.isInteger(value);
    case 'boolean':
      return typeof value === 'boolean';
    case 'array':
      return Array.isArray(value);
    case 'object':
      return isRecord(value);
    case 'null':
      return value === null;
    default:
      return false;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

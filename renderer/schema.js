/**
 * Minimal JSON Schema validator (common draft-07 / 2020-12 keywords, local $ref only).
 * Returns [{ path: (string|number)[], message }].
 */
function validateJsonSchema(rootSchema, data) {
  const MAX_DEPTH = 64;

  const typeOf = (value) => {
    if (value === null) return 'null';
    if (Array.isArray(value)) return 'array';
    return typeof value;
  };

  const matchesType = (value, type) => {
    if (type === 'integer') return typeof value === 'number' && Number.isInteger(value);
    return typeOf(value) === type;
  };

  const deepEqual = (a, b) => {
    if (a === b) return true;
    if (typeOf(a) !== typeOf(b) || typeof a !== 'object') return false;
    if (Array.isArray(a)) return a.length === b.length && a.every((item, index) => deepEqual(item, b[index]));
    const keysA = Object.keys(a);
    return keysA.length === Object.keys(b).length && keysA.every((key) => key in b && deepEqual(a[key], b[key]));
  };

  const resolveRef = (ref) => {
    if (typeof ref !== 'string' || !ref.startsWith('#')) return undefined;
    let node = rootSchema;
    for (const part of ref.slice(1).split('/').filter(Boolean)) {
      node = node?.[decodeURIComponent(part).replace(/~1/g, '/').replace(/~0/g, '~')];
    }
    return node;
  };

  const show = (value) => JSON.stringify(value);

  function validate(schema, value, path, depth) {
    if (schema === false) return [{ path, message: 'No value is allowed here' }];
    if (!schema || typeof schema !== 'object' || depth > MAX_DEPTH) return [];

    const errors = [];
    const add = (message, at = path) => errors.push({ path: at, message });
    const kind = typeOf(value);

    if (schema.$ref) errors.push(...validate(resolveRef(schema.$ref), value, path, depth + 1));

    if (schema.type !== undefined) {
      const types = [].concat(schema.type);
      if (!types.some((type) => matchesType(value, type))) add(`Expected ${types.join(' or ')}, got ${kind}`);
    }
    if (Array.isArray(schema.enum) && !schema.enum.some((option) => deepEqual(option, value))) {
      add(`Must be one of: ${schema.enum.map((option) => show(option)).join(', ')}`);
    }
    if ('const' in schema && !deepEqual(schema.const, value)) add(`Must equal ${show(schema.const)}`);

    if (kind === 'string') {
      if (schema.minLength !== undefined && [...value].length < schema.minLength) add(`Must be at least ${schema.minLength} characters`);
      if (schema.maxLength !== undefined && [...value].length > schema.maxLength) add(`Must be at most ${schema.maxLength} characters`);
      if (typeof schema.pattern === 'string') {
        try {
          if (!new RegExp(schema.pattern, 'u').test(value)) add(`Must match pattern ${schema.pattern}`);
        } catch {
          // Unsupported pattern syntax is ignored.
        }
      }
    }

    if (kind === 'number') {
      if (schema.minimum !== undefined && value < schema.minimum) add(`Must be >= ${schema.minimum}`);
      if (schema.maximum !== undefined && value > schema.maximum) add(`Must be <= ${schema.maximum}`);
      if (typeof schema.exclusiveMinimum === 'number' && value <= schema.exclusiveMinimum) add(`Must be > ${schema.exclusiveMinimum}`);
      if (typeof schema.exclusiveMaximum === 'number' && value >= schema.exclusiveMaximum) add(`Must be < ${schema.exclusiveMaximum}`);
      if (schema.multipleOf > 0 && Math.abs(value / schema.multipleOf - Math.round(value / schema.multipleOf)) > 1e-9) {
        add(`Must be a multiple of ${schema.multipleOf}`);
      }
    }

    if (kind === 'array') {
      if (schema.minItems !== undefined && value.length < schema.minItems) add(`Must have at least ${schema.minItems} items`);
      if (schema.maxItems !== undefined && value.length > schema.maxItems) add(`Must have at most ${schema.maxItems} items`);
      if (schema.uniqueItems && value.some((item, index) => value.findIndex((other) => deepEqual(item, other)) !== index)) {
        add('Items must be unique');
      }
      const tuple = Array.isArray(schema.prefixItems) ? schema.prefixItems : Array.isArray(schema.items) ? schema.items : [];
      const rest = Array.isArray(schema.items) ? schema.additionalItems : schema.items;
      value.forEach((item, index) => {
        const itemSchema = index < tuple.length ? tuple[index] : rest;
        errors.push(...validate(itemSchema, item, [...path, index], depth + 1));
      });
    }

    if (kind === 'object') {
      const keys = Object.keys(value);
      for (const key of schema.required || []) {
        if (!(key in value)) add(`Missing required property "${key}"`);
      }
      if (schema.minProperties !== undefined && keys.length < schema.minProperties) add(`Must have at least ${schema.minProperties} properties`);
      if (schema.maxProperties !== undefined && keys.length > schema.maxProperties) add(`Must have at most ${schema.maxProperties} properties`);
      const patterns = Object.entries(schema.patternProperties || {}).flatMap(([source, subschema]) => {
        try {
          return [[new RegExp(source, 'u'), subschema]];
        } catch {
          return [];
        }
      });
      for (const key of keys) {
        const childPath = [...path, key];
        let matched = false;
        if (schema.properties && Object.hasOwn(schema.properties, key)) {
          matched = true;
          errors.push(...validate(schema.properties[key], value[key], childPath, depth + 1));
        }
        for (const [pattern, subschema] of patterns) {
          if (pattern.test(key)) {
            matched = true;
            errors.push(...validate(subschema, value[key], childPath, depth + 1));
          }
        }
        if (!matched && schema.additionalProperties !== undefined) {
          if (schema.additionalProperties === false) add(`Property "${key}" is not allowed`, childPath);
          else errors.push(...validate(schema.additionalProperties, value[key], childPath, depth + 1));
        }
      }
    }

    if (Array.isArray(schema.allOf)) {
      for (const subschema of schema.allOf) errors.push(...validate(subschema, value, path, depth + 1));
    }
    if (Array.isArray(schema.anyOf) && !schema.anyOf.some((subschema) => validate(subschema, value, path, depth + 1).length === 0)) {
      add('Does not match any of the allowed schemas');
    }
    if (Array.isArray(schema.oneOf)) {
      const matches = schema.oneOf.filter((subschema) => validate(subschema, value, path, depth + 1).length === 0).length;
      if (matches === 0) add('Does not match any of the allowed schemas');
      else if (matches > 1) add('Matches more than one of the allowed schemas');
    }
    if (schema.not !== undefined && validate(schema.not, value, path, depth + 1).length === 0) add('Matches a schema that is not allowed');
    if (schema.if !== undefined) {
      const branch = validate(schema.if, value, path, depth + 1).length === 0 ? schema.then : schema.else;
      if (branch !== undefined) errors.push(...validate(branch, value, path, depth + 1));
    }

    return errors;
  }

  return validate(rootSchema, data, [], 0);
}

if (typeof module !== 'undefined') module.exports = { validateJsonSchema };

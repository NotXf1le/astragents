// Small JSON Schema 2020-12 subset used by the generated Worker validators.
// The scientific schemas use ordinary structural keywords; this keeps the
// replay path independent of AJV and of Node-only module loaders.

import { stableJson } from './json.mjs';

const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

function resolveRef(ref, root, registry) {
  if (ref.startsWith('#/')) {
    return ref.slice(2).split('/').reduce((value, part) => value?.[part.replaceAll('~1', '/').replaceAll('~0', '~')], root);
  }
  const [name, fragment = ''] = ref.split('#', 2);
  const document = registry.get(name) ?? registry.get(name.split('/').at(-1));
  if (!document) return undefined;
  if (!fragment) return document;
  return fragment.slice(1).split('/').reduce((value, part) => value?.[part.replaceAll('~1', '/').replaceAll('~0', '~')], document);
}

function typeMatches(value, type) {
  if (type === 'object') return object(value);
  if (type === 'array') return Array.isArray(value);
  if (type === 'string') return typeof value === 'string';
  if (type === 'number') return typeof value === 'number' && Number.isFinite(value);
  if (type === 'integer') return typeof value === 'number' && Number.isSafeInteger(value);
  if (type === 'boolean') return typeof value === 'boolean';
  if (type === 'null') return value === null;
  return true;
}

function pointer(path, name) {
  return `${path || '/'}${path && !path.endsWith('/') ? '/' : ''}${name}`;
}

function validateNode(value, schema, root, registry, path, seen) {
  if (!schema || typeof schema !== 'object') return null;
  if (schema.$ref) {
    const target = resolveRef(schema.$ref, root, registry);
    if (!target) return 'SCHEMA_REF_UNRESOLVED';
    return validateNode(value, target, schema.$ref.startsWith('#/') ? root : target, registry, path, seen);
  }
  if (seen.has(schema)) return null;
  const nextSeen = new Set(seen);
  nextSeen.add(schema);
  if (schema.allOf) {
    for (const child of schema.allOf) {
      const error = validateNode(value, child, root, registry, path, nextSeen);
      if (error) return error;
    }
  }
  if (schema.anyOf && !schema.anyOf.some((child) => !validateNode(value, child, root, registry, path, new Set(nextSeen)))) return 'ANY_OF_INVALID';
  if (schema.oneOf && schema.oneOf.filter((child) => !validateNode(value, child, root, registry, path, new Set(nextSeen))).length !== 1) return 'ONE_OF_INVALID';
  if (Object.hasOwn(schema, 'const') && stableJson(value) !== stableJson(schema.const)) return 'CONST_INVALID';
  if (schema.enum && !schema.enum.some((candidate) => stableJson(candidate) === stableJson(value))) return 'ENUM_INVALID';
  if (schema.not && !validateNode(value, schema.not, root, registry, path, new Set(nextSeen))) return 'NOT_INVALID';
  if (schema.if) {
    const condition = !validateNode(value, schema.if, root, registry, path, new Set(nextSeen));
    const branch = condition ? schema.then : schema.else;
    if (branch) {
      const error = validateNode(value, branch, root, registry, path, new Set(nextSeen));
      if (error) return error;
    }
  }
  if (schema.type) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (!types.some((type) => typeMatches(value, type))) return 'TYPE_INVALID';
  }
  if (typeof value === 'string') {
    if (schema.minLength !== undefined && Array.from(value).length < schema.minLength) return 'MIN_LENGTH_INVALID';
    if (schema.maxLength !== undefined && Array.from(value).length > schema.maxLength) return 'MAX_LENGTH_INVALID';
    if (schema.pattern && !(new RegExp(schema.pattern, 'u')).test(value)) return 'PATTERN_INVALID';
    if (schema.format === 'date-time' && (!Number.isFinite(Date.parse(value)))) return 'DATE_TIME_INVALID';
    if (schema.format === 'uuid' && !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(value)) return 'UUID_INVALID';
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return 'FINITE_INVALID';
    if (schema.minimum !== undefined && value < schema.minimum) return 'MINIMUM_INVALID';
    if (schema.maximum !== undefined && value > schema.maximum) return 'MAXIMUM_INVALID';
    if (schema.exclusiveMinimum !== undefined && value <= schema.exclusiveMinimum) return 'EXCLUSIVE_MINIMUM_INVALID';
    if (schema.exclusiveMaximum !== undefined && value >= schema.exclusiveMaximum) return 'EXCLUSIVE_MAXIMUM_INVALID';
  }
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) return 'MIN_ITEMS_INVALID';
    if (schema.maxItems !== undefined && value.length > schema.maxItems) return 'MAX_ITEMS_INVALID';
    if (schema.uniqueItems && new Set(value.map((item) => stableJson(item))).size !== value.length) return 'UNIQUE_ITEMS_INVALID';
    if (schema.items) for (let index = 0; index < value.length; index += 1) {
      const error = validateNode(value[index], schema.items, root, registry, `${path}/${index}`, new Set(nextSeen));
      if (error) return `${error}:${path}/${index}`;
    }
    if (schema.contains) {
      const count = value.filter((item) => !validateNode(item, schema.contains, root, registry, path, new Set(nextSeen))).length;
      if (schema.minContains !== undefined && count < schema.minContains) return 'MIN_CONTAINS_INVALID';
      if (schema.maxContains !== undefined && count > schema.maxContains) return 'MAX_CONTAINS_INVALID';
      if (schema.minContains === undefined && !count) return 'CONTAINS_INVALID';
    }
  }
  if (object(value)) {
    const propertyCount = Object.keys(value).length;
    if (schema.minProperties !== undefined && propertyCount < schema.minProperties) return 'MIN_PROPERTIES_INVALID';
    if (schema.maxProperties !== undefined && propertyCount > schema.maxProperties) return 'MAX_PROPERTIES_INVALID';
    if (Array.isArray(schema.required)) for (const name of schema.required) if (!Object.hasOwn(value, name)) return `REQUIRED_INVALID:${pointer(path, name)}`;
    if (schema.dependentRequired && object(schema.dependentRequired)) for (const [name, dependencies] of Object.entries(schema.dependentRequired)) if (Object.hasOwn(value, name)) {
      if (Array.isArray(dependencies)) for (const dependency of dependencies) if (!Object.hasOwn(value, dependency)) return `DEPENDENT_REQUIRED_INVALID:${pointer(path, dependency)}`;
    }
    if (schema.propertyNames) for (const name of Object.keys(value)) {
      const error = validateNode(name, schema.propertyNames, root, registry, pointer(path, name), new Set(nextSeen));
      if (error) return `PROPERTY_NAME_INVALID:${error}`;
    }
    if (schema.properties && object(schema.properties)) for (const [name, child] of Object.entries(schema.properties)) if (Object.hasOwn(value, name)) {
      const error = validateNode(value[name], child, root, registry, pointer(path, name), new Set(nextSeen));
      if (error) return error;
    }
    if (schema.additionalProperties !== undefined) {
      for (const name of Object.keys(value)) if (!schema.properties || !Object.hasOwn(schema.properties, name)) {
        if (schema.additionalProperties === false) return `ADDITIONAL_PROPERTY:${pointer(path, name)}`;
        if (schema.additionalProperties && typeof schema.additionalProperties === 'object') {
          const error = validateNode(value[name], schema.additionalProperties, root, registry, pointer(path, name), new Set(nextSeen));
          if (error) return error;
        }
      }
    }
  }
  return null;
}

export function validateJsonSchema(value, schema, { registry = new Map(), root = schema } = {}) {
  const error = validateNode(value, schema, root, registry, '', new Set());
  if (error) throw new Error(`SCHEMA_VALIDATION_FAILED:${error}`);
  return true;
}

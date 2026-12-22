const assert = require('node:assert/strict');
const { test } = require('node:test');
const { findJsonError } = require('../renderer/json-error');
const { validateJsonSchema } = require('../renderer/schema');
const ValueHints = require('../renderer/value-hints');
const { highlightJson } = require('../renderer/json-highlight');

test('highlightJson tokenizes and escapes', () => {
  const html = highlightJson('{"a<b": ["x&y", -1.5e2, true, null]}');
  assert.match(html, /<span class="hl-key">"a&lt;b"<\/span>/);
  assert.match(html, /<span class="hl-string">"x&amp;y"<\/span>/);
  assert.match(html, /<span class="hl-number">-1\.5e2<\/span>/);
  assert.match(html, /<span class="hl-literal">true<\/span>/);
  assert.equal(highlightJson('  \n'), '  \n');
});

test('ValueHints recognises hex colors', () => {
  for (const color of ['#fff', '#FFFF', '#12ab34', '#12ab34cc']) assert.equal(ValueHints.hexColor(color), color);
  for (const text of ['fff', '#ff', '#12345', '#ggg', 12, null]) assert.equal(ValueHints.hexColor(text), null);
});

test('ValueHints only accepts http(s) URLs', () => {
  assert.equal(ValueHints.httpUrl('https://example.com/a?b=1'), 'https://example.com/a?b=1');
  for (const text of ['javascript:alert(1)', 'file:///etc/passwd', 'ftp://x.y', 'https://a b', 'example.com', 5]) {
    assert.equal(ValueHints.httpUrl(text), null);
  }
});

test('ValueHints describes timestamps', () => {
  assert.equal(ValueHints.timestamp(1700000000).iso, '2023-11-14T22:13:20.000Z');
  assert.equal(ValueHints.timestamp(1700000000000).source, 'epoch milliseconds');
  assert.equal(ValueHints.timestamp('2023-11-14T22:13:20Z').iso, '2023-11-14T22:13:20.000Z');
  for (const value of [42, 1.5, '2023-11-14', 'hello', true, 99999999999999]) assert.equal(ValueHints.timestamp(value), null);
});

test('findJsonError returns null for valid JSON', () => {
  assert.equal(findJsonError('{"a": [1, 2.5e3, true, null, "x\\n"]}'), null);
});

test('findJsonError reports line and column', () => {
  const error = findJsonError('{\n  "a": 1,\n  "b": }\n}');
  assert.equal(error.line, 3);
  assert.equal(error.column, 8);
});

test('findJsonError flags trailing commas, unterminated strings and trailing content', () => {
  assert.equal(findJsonError('{"a": 1,}').message, 'Expected property name');
  assert.equal(findJsonError('{"a": "x').message, 'Unterminated string');
  assert.equal(findJsonError('{} x').message, 'Unexpected content after end of document');
  assert.equal(findJsonError('[1, 2').message, "Expected ',' or ']'");
});

test('findJsonError agrees with JSON.parse on invalid input', () => {
  for (const text of ['', '{', '[,]', "{'a': 1}", '01', '"\t"', '{"a" 1}']) {
    assert.throws(() => JSON.parse(text));
    assert.ok(findJsonError(text), `expected an error for ${JSON.stringify(text)}`);
  }
});

test('validateJsonSchema checks types, required and additionalProperties', () => {
  const schema = {
    type: 'object',
    required: ['name'],
    additionalProperties: false,
    properties: { name: { type: 'string', minLength: 2 }, age: { type: 'integer', minimum: 0 } }
  };
  assert.deepEqual(validateJsonSchema(schema, { name: 'Al', age: 3 }), []);
  const errors = validateJsonSchema(schema, { age: -1.5, extra: true });
  assert.deepEqual(errors.map((e) => e.path.join('.')).sort(), ['', 'age', 'age', 'extra']);
});

test('validateJsonSchema handles arrays, enums, $ref and combinators', () => {
  const schema = {
    definitions: { tag: { enum: ['a', 'b'] } },
    type: 'array',
    items: { $ref: '#/definitions/tag' },
    uniqueItems: true,
    maxItems: 3
  };
  assert.deepEqual(validateJsonSchema(schema, ['a', 'b']), []);
  assert.deepEqual(validateJsonSchema(schema, ['a', 'c', 'a']).map((e) => e.path.join('.')).sort(), ['', '1']);
  assert.equal(validateJsonSchema({ oneOf: [{ type: 'string' }, { type: 'number' }] }, true).length, 1);
  assert.equal(validateJsonSchema({ anyOf: [{ type: 'string' }, { type: 'number' }] }, 5).length, 0);
});

/** Locates the first syntax error in JSON text. Returns { offset, line, column, message } or null if valid. */
function findJsonError(text) {
  const length = text.length;
  let i = 0;

  const fail = (message, at = i) => {
    throw { offset: at, message };
  };
  const skipWhitespace = () => {
    while (i < length && (text[i] === ' ' || text[i] === '\t' || text[i] === '\n' || text[i] === '\r')) i += 1;
  };
  const unexpected = () => (i >= length ? 'Unexpected end of input' : `Unexpected character '${text[i]}'`);
  const numberPattern = /-?(0|[1-9]\d*)(\.\d+)?([eE][+-]?\d+)?/y;

  function parseString() {
    const start = i;
    i += 1;
    while (i < length) {
      const character = text[i];
      if (character === '"') {
        i += 1;
        return;
      }
      if (character === '\\') {
        const escape = text[i + 1];
        if (escape === 'u') {
          if (!/^[0-9a-fA-F]{4}$/.test(text.slice(i + 2, i + 6))) fail('Invalid unicode escape', i);
          i += 6;
        } else if (escape !== undefined && '"\\/bfnrt'.includes(escape)) {
          i += 2;
        } else {
          fail('Invalid escape sequence', i);
        }
      } else if (character < ' ') {
        fail('Control character in string', i);
      } else {
        i += 1;
      }
    }
    fail('Unterminated string', start);
  }

  function parseNumber() {
    numberPattern.lastIndex = i;
    const match = numberPattern.exec(text);
    if (!match) fail('Invalid number');
    i += match[0].length;
  }

  function parseObject() {
    i += 1;
    skipWhitespace();
    if (text[i] === '}') {
      i += 1;
      return;
    }
    for (;;) {
      skipWhitespace();
      if (text[i] !== '"') fail(i >= length ? 'Unexpected end of input' : 'Expected property name');
      parseString();
      skipWhitespace();
      if (text[i] !== ':') fail("Expected ':' after property name");
      i += 1;
      parseValue();
      skipWhitespace();
      if (text[i] === ',') {
        i += 1;
        continue;
      }
      if (text[i] === '}') {
        i += 1;
        return;
      }
      fail("Expected ',' or '}'");
    }
  }

  function parseArray() {
    i += 1;
    skipWhitespace();
    if (text[i] === ']') {
      i += 1;
      return;
    }
    for (;;) {
      parseValue();
      skipWhitespace();
      if (text[i] === ',') {
        i += 1;
        continue;
      }
      if (text[i] === ']') {
        i += 1;
        return;
      }
      fail("Expected ',' or ']'");
    }
  }

  function parseValue() {
    skipWhitespace();
    const character = text[i];
    if (character === '{') return parseObject();
    if (character === '[') return parseArray();
    if (character === '"') return parseString();
    if (character === '-' || (character >= '0' && character <= '9')) return parseNumber();
    for (const literal of ['true', 'false', 'null']) {
      if (text.startsWith(literal, i)) {
        i += literal.length;
        return undefined;
      }
    }
    return fail(unexpected());
  }

  try {
    parseValue();
    skipWhitespace();
    if (i < length) fail('Unexpected content after end of document');
  } catch (error) {
    if (typeof error?.offset !== 'number') return null;
    const before = text.slice(0, error.offset);
    const line = before.split('\n').length;
    const column = error.offset - (before.lastIndexOf('\n') + 1) + 1;
    return { offset: error.offset, line, column, message: error.message };
  }
  return null;
}

if (typeof module !== 'undefined') module.exports = { findJsonError };

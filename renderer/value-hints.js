/** Pure helpers that recognise special-looking values (colors, URLs, timestamps). */
const ValueHints = (() => {
  const HEX_COLOR = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
  const ISO_DATE_TIME = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?$/i;
  const SECONDS_RANGE = [946684800, 4102444800]; // 2000-01-01 .. 2100-01-01

  /** Returns the color string if `value` is a hex color, otherwise null. */
  function hexColor(value) {
    return typeof value === 'string' && HEX_COLOR.test(value) ? value : null;
  }

  /** Returns a normalized http(s) URL string, otherwise null. */
  function httpUrl(value) {
    if (typeof value !== 'string' || !/^https?:\/\/\S+$/i.test(value)) return null;
    try {
      const url = new URL(value);
      return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : null;
    } catch {
      return null;
    }
  }

  /** Describes numbers that look like epoch seconds/milliseconds and ISO date-time strings. */
  function timestamp(value) {
    let ms = null;
    let source = null;
    if (typeof value === 'number' && Number.isFinite(value)) {
      if (value >= SECONDS_RANGE[0] && value < SECONDS_RANGE[1]) {
        ms = value * 1000;
        source = 'epoch seconds';
      } else if (value >= SECONDS_RANGE[0] * 1000 && value < SECONDS_RANGE[1] * 1000) {
        ms = value;
        source = 'epoch milliseconds';
      }
    } else if (typeof value === 'string' && ISO_DATE_TIME.test(value)) {
      ms = Date.parse(value);
      source = 'ISO 8601';
    }
    if (ms === null || Number.isNaN(ms)) return null;
    const date = new Date(ms);
    return { source, iso: date.toISOString(), local: date.toLocaleString() };
  }

  return { hexColor, httpUrl, timestamp };
})();

if (typeof module !== 'undefined') module.exports = ValueHints;

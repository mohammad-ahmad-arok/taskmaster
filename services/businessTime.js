const { fail } = require('./database');
const zone = 'Asia/Damascus';
const format = new Intl.DateTimeFormat('en-CA', {
  timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
});

function localParts(instant) {
  return Object.fromEntries(format.formatToParts(instant).map(({ type, value }) => [type, value]));
}

function localDay(instant = new Date()) {
  const { year, month, day } = localParts(instant);
  return year + '-' + month + '-' + day;
}

function date(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
      value < '1000-01-01' || value > '9999-12-31') fail(400, 'Invalid date');
  const parsed = new Date(value + 'T00:00:00Z');
  if (!Number.isFinite(+parsed) || parsed.toISOString().slice(0, 10) !== value) fail(400, 'Invalid date');
  return value;
}

function nextDay(day, amount = 1) {
  const result = new Date(date(day) + 'T00:00:00Z');
  result.setUTCDate(result.getUTCDate() + amount);
  return result.toISOString().slice(0, 10);
}

function localInstant(day, time) {
  const wall = Date.parse(date(day) + 'T' + time.slice(0, 5) + ':00Z');
  let result = wall;
  for (let i = 0; i < 3; i++) {
    const p = localParts(new Date(result));
    const local = Date.parse(p.year + '-' + p.month + '-' + p.day + 'T' + p.hour + ':' + p.minute + ':00Z');
    if (local === wall) return new Date(result);
    result += wall - local;
  }
  fail(400, 'Local time does not exist in Asia/Damascus');
}

function instant(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/.test(value)) {
    fail(400, 'Use an ISO 8601 timestamp with an offset');
  }
  date(value.slice(0, 10));
  const result = new Date(value);
  if (!Number.isFinite(+result)) fail(400, 'Invalid timestamp');
  return result;
}

function deadline(value) {
  return typeof value === 'string' && value.length === 10 ? localInstant(value, '17:00') : instant(value);
}

module.exports = { localDay, nextDay, date, localInstant, instant, deadline };

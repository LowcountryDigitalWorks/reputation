#!/usr/bin/env node
/**
 * Offline stdin-only manual aggregate observation comparison.
 *
 * Reads ONE bounded JSON object from stdin; returns the source-only report on
 * stdout. Rejects unknown keys and all invalid/PII-shaped inputs without ever
 * echoing the supplied JSON to stdout or stderr. No files, network, storage,
 * clocks, provider connections or customer delivery are used.
 */
import { compareAggregateObservations } from '../src/aggregate-monitor.mjs';

const MAX_BYTES = 16 * 1024;
const INPUT_FIELDS = new Set(['previous', 'current', 'asOf', 'maxAgeHours']);

function plainObject(obj) {
  return obj !== null && typeof obj === 'object' &&
    !Array.isArray(obj) && Object.getPrototypeOf(obj) === Object.prototype;
}

async function boundedStdin() {
  let total = 0;
  const chunks = [];
  for await (const chunk of process.stdin) {
    const bytes = Buffer.from(chunk);
    total += bytes.byteLength;
    if (total > MAX_BYTES) throw new TypeError('input too large');
    chunks.push(bytes);
  }
  if (total === 0) throw new TypeError('empty input');
  // Reject malformed UTF-8 instead of silently replacing invalid bytes.
  return new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(Buffer.concat(chunks, total));
}

// JSON.parse validates syntax, but accepts repeated member names. Check the
// original, already syntax-validated text before using the parsed object.
// The bounded token scan ignores braces inside strings and compares decoded
// names within each object independently (including escaped equivalents).
function parseUniqueJson(text) {
  const parsed = JSON.parse(text);
  const stack = [];
  const tokens = /"(?:[^"\\]|\\[\s\S])*"|[{}\[\]]/g;
  for (const match of text.matchAll(tokens)) {
    const token = match[0];
    if (token === '{') stack.push(new Set());
    else if (token === '[') stack.push(null);
    else if (token === '}' || token === ']') stack.pop();
    else if (/^[ \t\r\n]*:/.test(text.slice(match.index + token.length))) {
      const keys = stack.at(-1);
      const key = JSON.parse(token);
      if (!(keys instanceof Set) || keys.has(key)) throw new TypeError('ambiguous JSON member');
      keys.add(key);
    }
  }
  return parsed;
}

try {
  const request = parseUniqueJson(await boundedStdin());
  if (!plainObject(request)) throw new TypeError('request object required');
  if (Object.keys(request).some(key => !INPUT_FIELDS.has(key))) {
    throw new TypeError('unknown request field');
  }
  if (!Object.hasOwn(request, 'previous') ||
      !Object.hasOwn(request, 'current') ||
      !Object.hasOwn(request, 'asOf')) {
    throw new TypeError('missing request field');
  }
  const config = {asOf: request.asOf};
  if (Object.hasOwn(request, 'maxAgeHours')) config.maxAgeHours = request.maxAgeHours;
  const report = compareAggregateObservations(request.previous, request.current, config);
  process.stdout.write(JSON.stringify(report) + '\n');
} catch {
  // Do not echo input, tokens, names, emails or rejected field values.
  process.stderr.write('AGGREGATE_INPUT_HOLD\n');
  process.exitCode = 2;
}

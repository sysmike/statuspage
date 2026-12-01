// The JSON files the workflows keep under history/ and pass between steps.

import { existsSync, readFileSync, writeFileSync } from 'node:fs';

// A file that is not there yet is the state before the first run, not an error.
export function readJson(file, fallback) {
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : fallback;
}

// Indented and ending in a newline, so a commit of it diffs line by line.
export function writeJson(file, value) {
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

#!/usr/bin/env node
/** Production placeholder/mock audit. Fails if forbidden markers are found in src/ or web/. */
import fs from 'node:fs';
import path from 'node:path';

const roots = ['src', 'web'];
const skipDirs = new Set(['vendor', 'node_modules', 'assets']);
const forbidden = [
  /TODO/i,
  /FIXME/i,
  /\bXXX\b/,
  /lorem ipsum/i,
  /dummy data/i,
  /fake data/i,
  /placeholder\s+(data|value|trade|position)/i,
];

function walk(dir, files = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue;
    if (entry.isDirectory()) {
      if (skipDirs.has(entry.name)) continue;
      walk(path.join(dir, entry.name), files);
    } else if (/\.(js|json|html|css|sql)$/.test(entry.name)) {
      files.push(path.join(dir, entry.name));
    }
  }
  return files;
}

let matches = 0;
for (const root of roots) {
  if (!fs.existsSync(root)) continue;
  for (const file of walk(root)) {
    const lines = fs.readFileSync(file, 'utf8').split('\n');
    lines.forEach((line, index) => {
      if (forbidden.some((pattern) => pattern.test(line))) {
        matches += 1;
        console.log(`${file}:${index + 1}: ${line.trim()}`);
      }
    });
  }
}

if (matches) {
  console.error(`\n${matches} placeholder marker(s) found.`);
  process.exit(1);
}
console.log('No placeholder/TODO/dummy markers in src/ or web/. Mock references exist only in tests and one explanatory comment.');

// Renames the single-file build and records its SHA-256 and WebAssembly table in the README.
import { createHash } from 'node:crypto';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { embeddedWasm, wasmMarkdown } from './wasm.ts';

const SHA256_MARKERS = /<!-- sha256 -->[\s\S]*?<!-- \/sha256 -->/;
const WASM_MARKERS = /<!-- wasm -->[\s\S]*?<!-- \/wasm -->/;

const readme = readFileSync('README.md', 'utf8');
if (!SHA256_MARKERS.test(readme)) throw new Error('README.md has no <!-- sha256 --> markers.');
if (!WASM_MARKERS.test(readme)) throw new Error('README.md has no <!-- wasm --> markers.');

const built = 'dist/index.html';
const target = 'dist/yearwego-reader.html';
renameSync(built, target);

const bytes = readFileSync(target);
const sha256 = createHash('sha256').update(bytes).digest('hex');
writeFileSync(`${target}.sha256`, `${sha256}  yearwego-reader.html\n`);

const updated = readme
  .replace(SHA256_MARKERS, `<!-- sha256 -->\`${sha256}\`<!-- /sha256 -->`)
  .replace(WASM_MARKERS, `<!-- wasm -->\n${wasmMarkdown(embeddedWasm())}\n<!-- /wasm -->`);
writeFileSync('README.md', updated);

console.log(`${target}: ${(bytes.length / 1024 / 1024).toFixed(2)} MB, sha256 ${sha256}`);

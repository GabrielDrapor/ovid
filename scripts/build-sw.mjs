// Make each app shell a distinct service worker release. A worker may still
// be waiting while a reader is using the previous release's lazy chunks.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';

const worker = readFileSync('public/sw.js', 'utf8');
const { files } = JSON.parse(readFileSync('build/asset-manifest.json', 'utf8'));
const assets = Object.values(files).filter((url) =>
  /^\/static\/.+\.(css|js)$/.test(url)
);
const version = createHash('sha256')
  .update(worker)
  .update(readFileSync('build/index.html'))
  .update(JSON.stringify(assets))
  .digest('hex')
  .slice(0, 16);

writeFileSync(
  'build/sw.js',
  `self.ovidBuild = ${JSON.stringify({ version, assets })};\n${worker}`
);

import { build } from 'esbuild';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync, readdirSync } from 'node:fs';
const dir = 'web/build/';
mkdirSync(dir, { recursive: true });
await build({
  entryPoints: ['web/src/main.tsx'],
  bundle: true,
  external: ['/app/ghostterm/*'],
  format: 'esm',
  target: ['es2022', 'safari16'],
  outfile: dir + 'app.js',
  minify: true,
  legalComments: 'inline',
  define: { 'process.env.NODE_ENV': '"production"' },
});
for (const f of ['index.html', 'logo.svg']) copyFileSync('web/' + f, dir + f);
copyFileSync(
  'node_modules/@fontsource-variable/jetbrains-mono/files/jetbrains-mono-latin-wght-normal.woff2',
  dir + 'mono.woff2',
);
const read = (f) => readFileSync(f, 'utf8');
const text = [
  'GhostTerm · https://github.com/steven754/ghostterm-fnos',
  read('LICENSE'),
  read('NOTICE'),
];
for (const name of readdirSync('licenses').sort()) text.push(name, read('licenses/' + name));
for (const name of ['react', 'react-dom', 'scheduler', 'lucide-react'])
  text.push(name, read('node_modules/' + name + '/LICENSE'));
writeFileSync(dir + 'licenses.txt', text.join('\n\n'));

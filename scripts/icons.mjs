import { Resvg } from '@resvg/resvg-js';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
const source = readFileSync('web/logo.svg');
const base = 'fnos/ghostterm/';
mkdirSync(base + 'app/ui/images', { recursive: true });
for (const size of [64, 256]) {
  const icon = new Resvg(source, { fitTo: { mode: 'width', value: size } }).render().asPng();
  writeFileSync(base + (size === 64 ? 'ICON.PNG' : 'ICON_256.PNG'), icon);
  writeFileSync(base + 'app/ui/images/ghostterm_' + size + '.png', icon);
}

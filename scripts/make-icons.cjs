// Render assets/icon.svg (and icon-small.svg for tiny sizes) to the PNGs the
// extensions ship. Needs Playwright:  node scripts/make-icons.cjs
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const svg = (name) => fs.readFileSync(path.join(ROOT, 'assets', name), 'utf8');
const OUT = [
  ['vscode-extension/icon.png', 256, 'icon.svg'],
  ['browser-extension/icons/128.png', 128, 'icon.svg'],
  ['browser-extension/icons/48.png', 48, 'icon.svg'],
  ['browser-extension/icons/32.png', 32, 'icon-small.svg'],
  ['browser-extension/icons/16.png', 16, 'icon-small.svg'],
];

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ deviceScaleFactor: 1 });
  for (const [file, size, source] of OUT) {
    await page.setViewportSize({ width: size, height: size });
    await page.setContent(
      `<html><body style="margin:0;background:transparent">
        <div id="i" style="width:${size}px;height:${size}px">${svg(source).replace('<svg ', `<svg width="${size}" height="${size}" `)}</div>
      </body></html>`
    );
    await page.locator('#i').screenshot({ path: path.join(ROOT, file), omitBackground: true });
    console.log(`${file} (${size}px)`);
  }
  await browser.close();
})();

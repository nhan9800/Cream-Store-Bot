// Opens studio.js in a private headless Chrome. three and playwright-core are
// workstation tools, read from an existing node_modules; the bot never needs them.
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';

const HERE = import.meta.dirname;
const BRANDS = path.resolve(HERE, '../../assets/telegram/brands');
const ORIGIN = 'http://studio.invalid';

export async function openStudio(modules) {
  const three = path.resolve(modules, 'three');
  const { chromium } = createRequire(path.resolve(modules, 'studio.js'))('playwright-core');
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-gpu', '--ignore-gpu-blocklist'] });
  try {
    const page = await browser.newPage(), problems = [];
    page.on('pageerror', error => problems.push(error.message));
    // Everything is served from disk; the page has no network.
    await page.route('**/*', route => {
      const { pathname } = new URL(route.request().url());
      if (pathname === '/') return route.fulfill({ contentType: 'text/html', body: `<!doctype html><script type="importmap">{"imports":{"three":"/three/build/three.module.js","three/addons/":"/three/examples/jsm/"}}</script><body><script type="module" src="/studio.js"></script>` });
      const file = pathname === '/studio.js' ? path.join(HERE, 'studio.js') : pathname.startsWith('/three/') ? path.join(three, pathname.slice(7)) : null;
      return file && fs.existsSync(file) ? route.fulfill({ contentType: 'text/javascript', body: fs.readFileSync(file) }) : route.abort();
    });
    await page.goto(`${ORIGIN}/`);
    await page.waitForFunction(() => window.studio, null, { timeout: 20_000 }).catch(() => { throw new Error(`Studio did not start: ${problems.join('; ')}`); });
    const brands = Object.fromEntries(fs.readdirSync(BRANDS).filter(file => file.endsWith('.svg')).map(file => [file.slice(0, -4), fs.readFileSync(path.join(BRANDS, file), 'utf8')]));
    const logo = `data:image/png;base64,${fs.readFileSync(path.join(BRANDS, 'cenar-logo.png'), 'base64')}`;
    const font = JSON.parse(fs.readFileSync(path.join(three, 'examples/fonts/helvetiker_bold.typeface.json'), 'utf8'));
    await page.evaluate(input => window.studio.init(input), { brands, logo, font });
    return {
      icon: (slot, px) => page.evaluate(([name, size]) => window.studio.openIcon(name, size), [slot, px]),
      scene: name => page.evaluate(value => window.studio.openScene(value), name),
      frame: async t => Buffer.from(await page.evaluate(value => window.studio.frame(value), t), 'base64'),
      close: () => browser.close(),
    };
  } catch (error) { await browser.close(); throw error; }
}

// Test-only loopback server: every dial is redirected to an in-memory demo SSH peer.
const { webkit } = require('playwright');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs'),
  path = require('node:path'),
  os = require('node:os');
const assert = require('node:assert/strict');
async function main() {
  const dir = path.resolve(process.argv[2] || 'out/ui');
  fs.mkdirSync(dir, { recursive: true });
  const bin = webkit.executablePath();
  assert.match(bin, /ms-playwright\/webkit-\d+\/pw_run\.sh$/);
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'ghostterm-e2e-'));
  const stop = path.join(temp, 'stop');
  const proc = spawn('go', ['test', '-v', '-run', '^TestUIFixture$', '-count=1', '.'], {
    env: { ...process.env, GHOSTTERM_UI_FIXTURE: 'yes', GHOSTTERM_UI_STOP: stop },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  let browser, page;
  const errors = [];
  try {
    const uri = await new Promise((resolve, reject) => {
      proc.stdout.on('data', (s) => {
        const match = s.toString().match(/UI_FIXTURE=(http:\/\/127\.0\.0\.1:\d+\/app\/ghostterm)/);
        if (match) resolve(match[1]);
      });
      proc.on('exit', () => reject(Error('Fixture unavailable')));
    });
    console.log('WebKit only', bin, 'loopback fixture ready');
    browser = await webkit.launch({ headless: true, executablePath: bin });
    page = await browser.newPage({
      viewport: { width: 1160, height: 720 },
      locale: 'zh-CN',
      reducedMotion: 'reduce',
    });
    page.on('pageerror', (e) => {
      errors.push(e.message);
      console.log('page exception', e.message.slice(0, 160));
    });
    page.on('console', (e) => {
      if (e.type() === 'error') console.log('console error', e.text().slice(0, 180));
    });
    page.setDefaultTimeout(5500);
    await page.route('**/*', (r) => {
      const u = new URL(r.request().url());
      return u.origin === new URL(uri).origin || u.protocol === 'data:' ? r.continue() : r.abort();
    });
    await page.goto(uri);
    // The fixture is reachable only on loopback. The test never uses a real SSH account.

    const button = (name) => page.getByRole('button', { name, exact: true }).first();
    const click = (name) => button(name).click();
    const shot = async (name) => {
      await page.evaluate(() => document.fonts.ready);
      await page.mouse.move(10, 5);
      await page.screenshot({ path: path.join(dir, name + '.png'), animations: 'disabled' });
    };
    const fit = async (name, width, height) => {
      await page.setViewportSize({ width, height });
      await page.evaluate(
        () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
      );
      const result = await page.evaluate(() =>
        Array.from(
          document.querySelectorAll(
            '.viewport,.topbar,main,.connect,.statusbar,.tabs,.shell,dialog[open]',
          ),
        )
          .filter((el) => el.offsetWidth && el.className !== 'tabs')
          .filter((el) => el.scrollWidth - el.clientWidth > 1)
          .map((el) => [el.className, el.clientWidth, el.scrollWidth]),
      );
      assert.deepEqual(result, [], name);
    };
    await button('连接').waitFor();
    await shot('connect');
    for (const [w, h] of [
      [320, 568],
      [375, 667],
      [390, 844],
      [720, 570],
      [768, 580],
      [1090, 593],
      [1160, 720],
    ]) {
      await fit('connect', w, h);
      if (w === 390) await shot('mobile');
      if (w === 320) {
        await click('展开侧栏');
        await click('本机 NAS');
      }
    }
    await click('添加主机');
    const field = (label) => page.locator('dialog').getByLabel(label, { exact: true });
    await field('主机名称').fill('开发环境');
    await field('分组').fill('实验室');
    await field('主机地址').fill('lab.example.org');
    await field('用户名').fill('demo');
    await field('加入收藏').check();
    await click('保存');
    await page.locator('.saved').first().click();
    await click('连接');
    await button('指纹一致，继续').waitFor();
    await shot('fingerprint');
    await click('指纹一致，继续');
    const pass = page.locator('input[name=password]');
    await pass.fill('demo-only');
    await click('登录');
    await button('SFTP 文件').waitFor();
    await page.locator('.visible canvas').first().waitFor();
    await page.keyboard.type('echo hello');
    await page.keyboard.press('Enter');
    await click('常用命令');
    await field('名称').fill('磁盘空间');
    await field('命令').fill('df -h');
    await click('添加命令');
    await click('填入终端');
    const contains = async (query, expected = '1 / 1') => {
      await click('查找终端输出');
      const field = page.locator('.focused .finder input');
      await field.fill(query);
      await page.locator('.focused .finder small').getByText(expected, { exact: true }).waitFor();
      await click('关闭查找');
    };
    await contains('df -h');
    await contains('Filesystem', '0 / 0');
    await page.keyboard.press('Enter');
    await contains('Filesystem');
    await shot('terminal');
    await click('查找终端输出');
    await page.getByPlaceholder('搜索终端输出').fill('ghostterm');
    await page.getByText('1 / 1', { exact: true }).waitFor();
    await click('关闭查找');
    await click('SFTP 文件');
    await page.getByText('空目录', { exact: true }).waitFor();
    await page
      .locator('.files input[type=file]')
      .setInputFiles({
        name: 'readme.txt',
        mimeType: 'text/plain',
        buffer: Buffer.from('GhostTerm'),
      });
    await page.getByText('readme.txt', { exact: true }).waitFor();
    await shot('sftp');
    const done = page.waitForEvent('download');
    await page.locator('.file').first().click();
    const file = await done;
    assert.equal(fs.readFileSync(await file.path(), 'utf8'), 'GhostTerm');
    await click('关闭文件');
    await fit('mobile-terminal', 390, 844);
    await page.getByRole('button', { name: 'Tab', exact: true }).waitFor();
    await shot('mobile-terminal');
    await fit('desktop-terminal', 1160, 720);
    await click('左右分屏');
    const side = page.locator('.pane').nth(1);
    await side.getByPlaceholder('SSH 用户名').fill('demo-nas');
    await side.getByRole('button', { name: '连接', exact: true }).click();
    await click('指纹一致，继续');
    await pass.fill('demo-only');
    await click('登录');
    await page.locator('.visible canvas').nth(1).waitFor();
    for (const cmd of ['pwd', 'ls -lh']) {
      await page.keyboard.type(cmd);
      await page.keyboard.press('Enter');
    }
    await contains('readme.txt');
    await shot('split');
    await page.locator('.pane').first().locator('canvas').click();
    await page.keyboard.type('pwd');
    await page.keyboard.press('Enter');
    await contains('/home/demo');
    await page.locator('.pane').nth(1).locator('canvas').click();
    await contains('/home/demo-nas');
    await click('上下分屏');
    await fit('split', 1090, 593);
    await click('新建标签');
    await click('本机 NAS');
    await page.getByPlaceholder('SSH 用户名').last().fill('demo');
    await click('连接');
    await pass.waitFor();
    await click('取消');
    await page.locator('.tab button').first().click();
    await click('偏好设置');
    await page.getByText('lab.example.org:22', { exact: true }).waitFor();
    await shot('settings');
    await page.getByText('晨光', { exact: false }).click();
    await click('保存外观');
    await page.locator('.shell[data-theme=dawn]').waitFor();
    await page.reload();
    await page.locator('.shell[data-theme=dawn]').waitFor();
    await page.locator('.saved').first().waitFor();
    await shot('dawn');
    assert.deepEqual(errors, []);
    console.log(
      'PASS responsive layout, groups, fingerprint, login, Ghostty, snippets, search, SFTP, split, tabs, saved profile, theme',
    );
  } catch (e) {
    if (page) await page.screenshot({ path: path.join(dir, 'failure.png') }).catch(() => {});
    throw e;
  } finally {
    if (browser) await browser.close();
    fs.writeFileSync(stop, '');
    if (proc.exitCode === null) await once(proc, 'exit');
    fs.unlinkSync(stop);
    fs.rmdirSync(temp);
  }
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});

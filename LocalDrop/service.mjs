import { spawnSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, rename, rmdir, unlink, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { createConnection, createServer } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { siteClient, watch } from './pickup.mjs';

const label = 'org.localdrop.pickup';
const domain = 'gui/' + process.getuid?.();
const target = domain + '/' + label;
const support = join(homedir(), 'Library', 'Application Support', 'LocalDrop');
const agents = join(homedir(), 'Library', 'LaunchAgents');
const plist = join(agents, label + '.plist');
const security = '/usr/bin/security';
const launchctl = '/bin/launchctl';

function run(command, args, input) {
  const result = spawnSync(command, args, { input, encoding: 'utf8', timeout: 30000 });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    if (command === security) throw new Error('无法访问 LocalDrop 钥匙串项目，请确认登录钥匙串已解锁。');
    throw new Error(command + ' 执行失败，' + result.stderr.trim());
  }
  return result.stdout;
}

function credential(origin) {
  return run(security, ['find-generic-password', '-s', label, '-a', origin, '-w']).trim();
}

function unlocked() {
  const check = 'ObjC.import("Security"); var k=Ref(), f=Ref(); ' +
    'var s=$.SecKeychainCopyDefault(k)||$.SecKeychainGetStatus(k[0],f); ' +
    'if(s) throw Error("Keychain status: "+s); String(f[0]&1)';
  return run('/usr/bin/osascript', ['-l', 'JavaScript', '-e', check]).trim() === '1';
}

function remember(origin, token) {
  // security reads the command from stdin, keeping the credential out of argv.
  run(security, ['-i'], 'add-generic-password -U -s ' + label + ' -a ' + origin +
    ' -X ' + Buffer.from(token).toString('hex') + '\n');
  if (credential(origin) !== token) throw new Error('钥匙串写入校验失败。');
}

async function rememberWhenUnlocked(origin, token) {
  for (;;) {
    await delay(60000);
    try {
      if (!unlocked()) continue;
      remember(origin, token);
      console.log('取件凭据已存入登录钥匙串，重新登录后可自动取件。');
      return;
    } catch (error) {
      console.error('暂时无法保存取件配置，将重试。', error.message);
    }
  }
}

// A one-use socket in a fresh owner-only directory transfers the initial credential in memory.
async function handoff(token, start) {
  const dir = await mkdtemp(join(support, 'init-'));
  const socket = join(dir, 'in');
  const server = createServer();
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(socket, resolve);
    });
    const received = new Promise((resolve, reject) => {
      server.once('connection', peer => {
        server.close();
        peer.once('error', reject);
        peer.once('data', data => data.toString() === 'ok' ? resolve() : reject(new Error('取件服务确认失败。')));
        peer.end(token);
      });
    });
    await start(socket);
    const timeout = new AbortController();
    try {
      await Promise.race([received, delay(30000, null, { signal: timeout.signal }).then(() => {
        throw new Error('等待后台取件服务超时，请查看 pickup.log。');
      })]);
    } finally { timeout.abort(); }
  } finally {
    if (server.listening) server.close();
    await rmdir(dir);
  }
}

async function serve(origin, socket) {
  // launchd retains its initial arguments across restarts, after the handoff is gone.
  if (socket && existsSync(socket)) {
    const peer = createConnection({ path: socket, allowHalfOpen: true });
    let token = '';
    for await (const bytes of peer) token += bytes;
    siteClient(origin, token);
    peer.end('ok');
    void rememberWhenUnlocked(origin, token);
    return watch(origin, token);
  }
  while (!unlocked()) await delay(60000);
  return watch(origin, credential(origin));
}

function loaded() {
  const result = spawnSync(launchctl, ['print', target], { stdio: 'ignore' });
  if (result.error) throw result.error;
  return result.status === 0;
}

export async function startInstalled() {
  try { await readFile(plist); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    throw new Error('尚未配置私有收件箱，请按 README 中的步骤安装 Mac 自动取件服务。');
  }
  if (!loaded()) run(launchctl, ['bootstrap', domain, plist]);
  run(launchctl, ['kickstart', target]);
  console.log('已启动 Mac 后台取件，可以关闭终端。');
}

async function install() {
  const origin = process.env.LOCALDROP_SITE;
  if (!origin || !/^https:\/\/[a-zA-Z0-9.-]+$/.test(origin) || new URL(origin).origin !== origin) {
    throw new Error('请将 LOCALDROP_SITE 设为仅本人可访问的 HTTPS 站点源地址。');
  }
  if (process.stdin.isTTY) throw new Error('请通过标准输入提供站点服务凭据。');
  let token = '';
  for await (const chunk of process.stdin) token += chunk;
  token = token.trim();
  const pending = await siteClient(origin, token)({ action: 'pending' });
  if (!Array.isArray(pending)) throw new Error('无法验证私有收件箱。');
  await mkdir(support, { recursive: true, mode: 0o700 });
  await mkdir(agents, { recursive: true, mode: 0o700 });
  const persistent = unlocked();
  if (persistent) remember(origin, token);
  const config = {
    Label: label,
    ProgramArguments: [process.execPath, join(support, 'service.mjs'), 'run', origin],
    EnvironmentVariables: { LOCALDROP_DIR: resolve(process.env.LOCALDROP_DIR || join(homedir(), 'LocalDrop')) },
    RunAtLoad: true, KeepAlive: true, ThrottleInterval: 30, ProcessType: 'Background',
    StandardOutPath: join(support, 'pickup.log'), StandardErrorPath: join(support, 'pickup.log'),
  };
  for (const file of ['service.mjs', 'pickup.mjs', 'storage.mjs', 'categories.mjs']) {
    await copyFile(new URL(file, import.meta.url), join(support, file + '.new'));
    await rename(join(support, file + '.new'), join(support, file));
  }
  async function register(socket) {
    const args = socket ? [...config.ProgramArguments, socket] : config.ProgramArguments;
    const xml = run('/usr/bin/plutil', ['-convert', 'xml1', '-o', '-', '--', '-'],
      JSON.stringify({ ...config, ProgramArguments: args }));
    await writeFile(plist + '.new', xml, { mode: 0o600 });
    if (loaded()) run(launchctl, ['bootout', target]);
    await rename(plist + '.new', plist);
    if (!socket) return startInstalled();
    run(launchctl, ['bootstrap', domain, plist]);
  }
  if (persistent) return register();
  await handoff(token, register);
  console.log('已在本次登录期间后台取件。钥匙串解锁后将自动保存凭据，保存前退出或重启需重新配置。');
}

async function uninstall() {
  const origin = run('/usr/bin/plutil', ['-extract', 'ProgramArguments.3', 'raw', '-o', '-', plist]).trim();
  if (loaded()) run(launchctl, ['bootout', target]);
  const item = ['-s', label, '-a', origin];
  const lookup = spawnSync(security, ['find-generic-password', ...item], { stdio: 'ignore' });
  if (lookup.error) throw lookup.error;
  if (lookup.status === 0) run(security, ['delete-generic-password', ...item]);
  else if (lookup.status !== 44) throw new Error('无法确认钥匙串凭据状态，请解锁后重试卸载。');
  await unlink(plist);
  console.log('已停用自动取件并移除钥匙串凭据，收件箱保留。');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.platform !== 'darwin') throw new Error('登录服务仅支持 macOS。');
  const [, , action, origin] = process.argv;
  if (action === 'run') await serve(origin, process.argv[4]);
  else if (action === 'install') await install();
  else if (action === 'uninstall') await uninstall();
  else throw new Error('请指定 install 或 uninstall。');
}

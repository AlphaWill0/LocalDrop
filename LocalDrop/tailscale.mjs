import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { isIPv4 } from 'node:net';
import { promisify } from 'node:util';

const run = promisify(execFile);
const macApp = '/Applications/Tailscale.app/Contents/MacOS/Tailscale';
const cli = process.platform === 'darwin' && existsSync(macApp) ? macApp : 'tailscale';

async function query(command, ...args) {
  const { stdout } = await run(cli, [command, '--json', ...args], { timeout: 5000 });
  return JSON.parse(stdout);
}

function privateIPv4(ip) {
  if (!isIPv4(ip)) return false;
  const [first, second] = ip.split('.').map(Number);
  return first === 100 && second >= 64 && second <= 127;
}

export async function tailscale(queryLocal = query) {
  const { BackendState, Self } = await queryLocal('status');
  const address = Self?.TailscaleIPs?.find(privateIPv4);
  const owner = Self?.UserID;
  if (BackendState !== 'Running' || !Self?.Online || !address || Self.Tags?.length ||
      !Number.isSafeInteger(owner) || owner <= 0) {
    throw new Error('请先在接收电脑上使用个人账号连接 Tailscale，并确认已分配私网 IPv4 地址。');
  }
  return {
    address,
    async owns(ip) {
      if (!privateIPv4(ip)) return false;
      const { Node, UserProfile } = await queryLocal('whois', ip);
      return Node?.User === owner && UserProfile?.ID === owner && !Node.Tags?.length &&
        Node.Addresses?.includes(ip + '/32') === true;
    },
  };
}

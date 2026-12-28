// The settings, read once at startup. Anything unsafe or unreadable stops the server here, with what to change.
import { fileURLToPath } from 'node:url';

export class ConfigError extends Error {}

const LOOPBACK = ['127.0.0.1', 'localhost', '::1'], WILDCARD = ['0.0.0.0', '::'];
const inUrl = (host) => (host.includes(':') ? `[${host}]` : host);
const isLoopbackName = (entry) => LOOPBACK.some((h) => entry === inUrl(h) || entry.startsWith(`${inUrl(h)}:`));

/** Every Host header this server answers to, and nothing else: that is what stops DNS rebinding. */
export function allowedHosts(host, port, extra = []) {
  const own = LOOPBACK.includes(host) ? LOOPBACK : WILDCARD.includes(host) ? [] : [host];
  // An entry without a port stands for this port and for the bare name, which is what a proxy on 80 or 443 passes on.
  return new Set([...own.map((h) => `${inUrl(h)}:${port}`), ...extra.flatMap((e) => (/:\d+$/.test(e.replace(/^\[.*\]/, '')) ? [e] : [e, `${e}:${port}`]))]);
}

export function readConfig(env = process.env) {
  const val = (k, d = '') => (env[k] ?? '').trim() || d;
  const flag = (k) => /^(1|true|yes|on)$/i.test(val(k));

  const host = val('HOST', '127.0.0.1').toLowerCase().replace(/^\[(.*)\]$/, '$1');
  const port = Number(val('PORT', '3032'));
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new ConfigError('PORT must be a number from 1 to 65535.');

  const extra = val('ALLOWED_HOSTS').toLowerCase().split(',').map((s) => s.trim()).filter(Boolean);
  for (const e of extra) if (!/^(\[[0-9a-f:.]+\]|[a-z0-9._-]+)(:\d{1,5})?$/.test(e)) throw new ConfigError(`ALLOWED_HOSTS has an entry that is not a host name: "${e}". Write names or addresses only, separated by commas, without http:// and without wildcards. Example: ALLOWED_HOSTS=192.168.1.50:3032,hair.example.com`);

  const password = env.APP_PASSWORD ?? '', trustProxy = flag('TRUST_PROXY');
  if (password && password.length < 8) throw new ConfigError('APP_PASSWORD must have at least 8 characters.');
  // A proxy in front of a loopback address is just as reachable as a LAN address, so it needs the password too.
  const reachable = !LOOPBACK.includes(host) || trustProxy || extra.some((e) => !isLoopbackName(e));
  if (reachable && !password && !flag('ALLOW_UNAUTHENTICATED_LAN')) {
    throw new ConfigError(`These settings let other devices reach Hair Studio (HOST=${host}${trustProxy ? ', TRUST_PROXY=1' : ''}${extra.length ? `, ALLOWED_HOSTS=${extra.join(',')}` : ''}), so it needs a password.
Set these in .env:
  APP_PASSWORD=   at least 8 characters
  ALLOWED_HOSTS=  the address you type in the browser, for example 192.168.1.50:${port}
Or set HOST=127.0.0.1 and leave ALLOWED_HOSTS and TRUST_PROXY empty to use it on this computer only.
ALLOW_UNAUTHENTICATED_LAN=1 skips the password: anyone who can reach this address can then see your photos and spend on your API key.`);
  }
  if (WILDCARD.includes(host) && !extra.length) throw new ConfigError(`HOST=${host} listens on every address, so ALLOWED_HOSTS must say which ones are yours. Set it in .env to what you type in the browser, for example ALLOWED_HOSTS=192.168.1.50:${port},localhost:${port}`);

  const monthlyBudgetUsd = Number(val('MONTHLY_BUDGET_USD', '10'));
  if (!Number.isFinite(monthlyBudgetUsd) || monthlyBudgetUsd < 0) throw new ConfigError('MONTHLY_BUDGET_USD must be an amount in dollars, like 10. 0 turns the limit off.');

  return {
    host, port, password, trustProxy, monthlyBudgetUsd,
    hosts: allowedHosts(host, port, extra),
    apiKey: val('GEMINI_API_KEY'),
    models: { text: val('TEXT_MODEL', 'gemini-3.5-flash-lite'), standard: val('IMAGE_MODEL', 'gemini-3.1-flash-image'), pro: val('IMAGE_MODEL_PRO', 'gemini-3-pro-image') },
    dataDir: val('DATA_DIR', fileURLToPath(new URL('../data/', import.meta.url))),
  };
}

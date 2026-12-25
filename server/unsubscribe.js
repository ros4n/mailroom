import dns from 'node:dns';
import https from 'node:https';
import net from 'node:net';

const blocked = new net.BlockList();
for (const [a, n] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 3]]) blocked.addSubnet(a, n, 'ipv4');
for (const [a, n] of [['::', 127], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8], ['64:ff9b::', 96]]) blocked.addSubnet(a, n, 'ipv6');
export const isPrivate = (ip) => {
  const v4 = ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i)?.[1] || ip;
  return !net.isIP(v4) || /^::ffff:/i.test(v4) || blocked.check(v4, net.isIPv4(v4) ? 'ipv4' : 'ipv6');
};

/**
 * One-click unsubscribe (RFC 8058). The address comes from an email, so it may
 * only reach public servers over https, and redirects are not followed.
 */
export function oneClick(url) {
  const u = new URL(url);
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (u.protocol !== 'https:' || (net.isIP(host) && isPrivate(host))) return Promise.reject(new Error('That unsubscribe link is not safe to open.'));
  return new Promise((resolve, reject) => {
    const req = https.request(u, {
      method: 'POST', timeout: 15_000, headers: { 'content-type': 'application/x-www-form-urlencoded', 'content-length': 26 },
      lookup: (h, o, cb) => dns.lookup(h, { ...o, all: true }, (e, found) => {
        if (e) return cb(e);
        if (!found.length || found.some((a) => isPrivate(a.address))) return cb(new Error('That unsubscribe link is not safe to open.'));
        o.all ? cb(null, found) : cb(null, found[0].address, found[0].family);
      }),
    }, (res) => { res.resume(); res.statusCode < 400 ? resolve() : reject(new Error(`The sender’s server answered with an error (${res.statusCode}).`)); });
    req.on('timeout', () => req.destroy(new Error('The sender’s server did not answer.')));
    req.on('error', reject);
    req.end('List-Unsubscribe=One-Click');
  });
}

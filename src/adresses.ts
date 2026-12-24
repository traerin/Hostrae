// Adresse d'un visiteur ou d'un intermédiaire ? (livraison 023) Si un proxy ne transmet pas la vraie adresse, tous les visiteurs
// semblent n'en faire qu'un : limites et journaux deviennent faux. La Supervision le signale.
import { BlockList, isIP } from 'node:net';
import { config } from './config.js';

const liste = (plages: string[]): BlockList => {
  const b = new BlockList();
  for (const p of plages) {
    const [a, m] = p.split('/'); const v = isIP(a);
    if (!v) continue; // « loopback », « uniquelocal »…
    b.addSubnet(a, Number(m ?? (v === 6 ? 128 : 32)), v === 6 ? 'ipv6' : 'ipv4');
  }
  return b;
};
// https://www.cloudflare.com/ips (inchangé depuis septembre 2023)
const cloudflare = liste(['173.245.48.0/20', '103.21.244.0/22', '103.22.200.0/22', '103.31.4.0/22', '141.101.64.0/18', '108.162.192.0/18', '190.93.240.0/20', '188.114.96.0/20',
  '197.234.240.0/22', '198.41.128.0/17', '162.158.0.0/15', '104.16.0.0/13', '104.24.0.0/14', '172.64.0.0/13', '131.0.72.0/22',
  '2400:cb00::/32', '2606:4700::/32', '2803:f800::/32', '2405:b500::/32', '2405:8100::/32', '2a06:98c0::/29', '2c0f:f248::/32']);
const proxies = liste(['127.0.0.0/8', '::1', ...config.proxiesDeConfiance]);

export function intermediaire(adresse: string | null | undefined): 'cloudflare' | 'proxy' | null {
  const a = (adresse ?? '').replace(/^::ffff:(?=\d+\.)/i, ''); const v = isIP(a);
  if (!v) return null;
  const f = v === 6 ? 'ipv6' : 'ipv4';
  return cloudflare.check(a, f) ? 'cloudflare' : proxies.check(a, f) ? 'proxy' : null;
}

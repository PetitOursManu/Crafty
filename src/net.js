// Requêtes sortantes vers un stockage externe (src/storage.js). L'adresse vient d'un utilisateur : sans précaution, le
// serveur servirait à atteindre son propre réseau (SSRF : services internes de l'hôte, métadonnées du fournisseur…).
// - http et https seulement, jamais d'identifiants dans l'adresse ;
// - adresses privées, de boucle locale et de lien local refusées sauf allowPrivate (stockage d'un administrateur, ou
//   réglage storage_private_hosts) ; le contrôle se fait dans la résolution DNS de la connexion elle-même (option lookup
//   de node:http), pas avant : un nom qui change de réponse entre deux résolutions ne passe pas ;
// - redirections suivies à la main, vers la même origine seulement (http → https du même hôte accepté), 3 au plus.
// node:http plutôt que fetch : fetch ne laisse pas choisir la résolution sans dépendance (undici).
import http from 'node:http';
import https from 'node:https';
import { lookup as dnsLookup } from 'node:dns';
import { BlockList, isIP } from 'node:net';
import { createReadStream } from 'node:fs';
import { Readable } from 'node:stream';

const PRIVATE = new BlockList();
for (const [net, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 4], ['240.0.0.0', 4]]) PRIVATE.addSubnet(net, bits, 'ipv4');
for (const [net, bits] of [['::', 127], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8]]) PRIVATE.addSubnet(net, bits, 'ipv6');

// Vrai pour une adresse que le serveur ne doit pas joindre pour le compte d'un utilisateur. Une adresse IPv4 écrite en
// IPv6 (::ffff:127.0.0.1, ::ffff:7f00:1) est jugée comme l'IPv4. Tout ce qui n'est pas une adresse est refusé.
export function isPrivateAddress(addr) {
  const a = String(addr || '').replace(/^\[|\]$/g, '');
  const fam = isIP(a);
  if (!fam) return true;
  if (fam === 4) return PRIVATE.check(a, 'ipv4');
  const dotted = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(a);
  if (dotted) return PRIVATE.check(dotted[1], 'ipv4');
  const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(a);
  if (hex) { const hi = parseInt(hex[1], 16), lo = parseInt(hex[2], 16); return PRIVATE.check(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`, 'ipv4'); }
  return PRIVATE.check(a, 'ipv6');
}

export const netErr = (code, message) => Object.assign(new Error(message), { code });

// Résolution de la connexion : seules les adresses permises sont rendues à node:net.
const guardedLookup = (allowPrivate) => (hostname, options, cb) => {
  if (typeof options === 'function') { cb = options; options = {}; }
  dnsLookup(hostname, { ...options, all: true }, (e, list) => {
    if (e) return cb(e);
    const ok = allowPrivate ? list : list.filter((x) => !isPrivateAddress(x.address));
    if (!ok.length) return cb(netErr('EPRIVATE', 'adresse privée refusée'));
    if (options.all) return cb(null, ok);
    cb(null, ok[0].address, ok[0].family);
  });
};

// Adresse d'un stockage donnée par un utilisateur : http(s), sans identifiants ni fragment. Renvoie l'URL ou lève EURL.
export function checkUrl(raw, { allowPrivate = false } = {}) {
  let u;
  try { u = new URL(String(raw)); } catch { throw netErr('EURL', 'adresse invalide'); }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw netErr('EURL', 'adresse invalide');
  if (u.username || u.password) throw netErr('EURL', 'adresse invalide');
  const host = u.hostname.replace(/^\[|\]$/g, '');
  // Adresse IP écrite telle quelle : node:net ne passe pas par lookup, le contrôle se fait ici.
  if (isIP(host) && !allowPrivate && isPrivateAddress(host)) throw netErr('EPRIVATE', 'adresse privée refusée');
  return u;
}

const MAX_TEXT = 8 * 1024 ** 2;
// Corps lu en mémoire (listes XML ou JSON) : 8 Mio au plus.
async function readAll(stream, max = MAX_TEXT) {
  const chunks = [];
  let n = 0;
  for await (const c of stream) {
    n += c.length;
    if (n > max) { stream.destroy(); throw netErr('ETOOBIG', 'réponse trop longue'); }
    chunks.push(c);
  }
  return Buffer.concat(chunks);
}

// body : null, Buffer, chaîne, ou { file, size } (fichier envoyé en flux, taille connue). timeout : inactivité du
// socket (pas la durée totale : un gros fichier peut prendre du temps).
export function request(url, { method = 'GET', headers = {}, body = null, allowPrivate = false, timeout = 30_000, redirects = 3 } = {}) {
  return new Promise((resolve, reject) => {
    let u;
    try { u = checkUrl(url, { allowPrivate }); } catch (e) { return reject(e); }
    const h = { 'User-Agent': 'Crafty', ...headers };
    const streamed = body && typeof body === 'object' && !Buffer.isBuffer(body);
    if (Buffer.isBuffer(body) || typeof body === 'string') h['Content-Length'] = Buffer.byteLength(body);
    else if (streamed) h['Content-Length'] = body.size;
    const req = (u.protocol === 'https:' ? https : http).request(u, { method, headers: h, lookup: guardedLookup(allowPrivate), timeout });
    req.on('timeout', () => req.destroy(netErr('ETIMEDOUT', 'délai dépassé')));
    req.on('error', reject);
    req.on('response', (res) => {
      const loc = res.headers.location;
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && loc && redirects > 0 && !streamed) {
        res.resume();
        let next;
        try { next = new URL(loc, u); } catch { return reject(netErr('EREDIRECT', 'redirection invalide')); }
        // Jamais vers un autre hôte : l'en-tête Authorization partirait chez un tiers.
        const sameHost = next.hostname === u.hostname && (next.protocol === u.protocol ? next.port === u.port : u.protocol === 'http:' && next.protocol === 'https:');
        if (!sameHost) return reject(netErr('EREDIRECT', `redirection vers ${next.host} refusée`));
        const get = res.statusCode === 303;
        return resolve(request(next.href, { method: get ? 'GET' : method, headers, body: get ? null : body, allowPrivate, timeout, redirects: redirects - 1 }));
      }
      resolve({
        status: res.statusCode, headers: res.headers, stream: res, url: u.href,
        buffer: (max) => readAll(res, max),
        text: async (max) => (await readAll(res, max)).toString('utf8'),
        json: async (max) => { const t = (await readAll(res, max)).toString('utf8'); try { return JSON.parse(t); } catch { return null; } },
        drain: () => { res.resume(); },
      });
    });
    if (streamed) {
      const src = body.file ? createReadStream(body.file) : Readable.from(body.stream);
      src.on('error', (e) => req.destroy(e));
      src.pipe(req);
    } else req.end(body ?? undefined);
  });
}

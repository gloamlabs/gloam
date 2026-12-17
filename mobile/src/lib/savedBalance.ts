// Read-only compatibility with app/src/lib/recovery.ts. Never write a backup,
// expose a generic signer, persist plaintext or use these totals to authorize spending.
import { gcm } from '@noble/ciphers/aes.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { keccak_256 } from '@noble/hashes/sha3.js';
import { bytesToHex, hexToBytes, utf8ToBytes as utf8, bytesToUtf8 } from '@noble/hashes/utils.js';
import { base64, base64urlnopad } from '@scure/base';
import assets from './balanceAssets.json';

const host = 'https://www.gloam.trade';
const order = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
export type SavedBalance = {
  fromWeb?: boolean;
  owner: string;
  savedAt: number;
  partial: boolean;
  lines: { network: string; symbol: string; quantity: string; usd: number | null }[];
};
type Reader = {
  signRawPayload(input: {
    organizationId: string; signWith: string; payload: string;
    encoding: 'PAYLOAD_ENCODING_HEXADECIMAL'; hashFunction: 'HASH_FUNCTION_NO_OP';
  }): Promise<{ r?: string; s?: string }>;
};
type Prices = Record<string, unknown>;
type Note = {
  chainId: number; pool: string; asset: string; amountWei: string; commitment: string;
  id: string; secret: string; status?: string; cashOut?: unknown; proofOutAt?: number;
  sweepPending?: boolean; unfunded?: boolean;
};

export function recoveryDigest(address: string) {
  if (!/^0x[0-9a-fA-F]{40}$/.test(address)) throw Error('Invalid account');
  const lower = address.slice(2).toLowerCase();
  const hash = bytesToHex(keccak_256(utf8(lower)));
  const owner = '0x' + Array.from(lower, (c,i) => parseInt(hash[i], 16) >= 8 ? c.toUpperCase() : c).join('');
  const message = [
    'www.gloam.trade wants you to sign in with your Ethereum account:', owner, '',
    'Create the key that backs up and restores your private balance on Gloam. It costs nothing and sends nothing. Anyone with this signature could open your backup, so only sign it on www.gloam.trade.',
    '', 'URI: https://www.gloam.trade', 'Version: 1', 'Chain ID: 1',
    'Nonce: gloamrecovery2', 'Issued At: 2026-10-31T00:00:00.000Z',
  ].join('\n');
  return bytesToHex(keccak_256(utf8('\x19Ethereum Signed Message:\n' + utf8(message).length + message)));
}

function summarize(plain: Uint8Array, owner: string, prices: Prices, marks: Prices): SavedBalance {
  const data = JSON.parse(bytesToUtf8(plain));
  if (data?.v !== 1 || !Number.isSafeInteger(data.savedAt) || data.savedAt <= 0 ||
      data.savedAt > Date.now() + 300000 || !Array.isArray(data.notes)) throw Error('Invalid backup');
  const result: SavedBalance = { owner, savedAt: data.savedAt, partial: false, lines: [] };
  const totals = new Map<string, bigint>();
  const seen = new Set<string>();
  for (const n of data.notes as Note[]) {
    if (n.status === 'recovered' || n.id.startsWith('pay-') || !n.secret || n.secret.length <= 10 ||
        n.cashOut || n.proofOutAt || n.sweepPending || n.unfunded) continue;
    const net = assets.find(c => c.id === n.chainId);
    if (!net || !net.vaults.includes(n.pool.toLowerCase())) { result.partial = true; continue; }
    if (!/^0x[0-9a-f]{64}$/i.test(n.commitment) || !/^[0-9]{1,78}$/.test(n.amountWei)) throw Error('Invalid note');
    const key = n.chainId + '/' + n.commitment.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const asset = n.asset.toLowerCase();
    if (!net.assets.some(a => a.asset === asset)) { result.partial = true; continue; }
    const id = net.id + '/' + asset;
    totals.set(id, (totals.get(id) ?? 0n) + BigInt(n.amountWei));
  }
  for (const net of assets) for (const token of net.assets) {
    const value = totals.get(net.id + '/' + token.asset);
    if (!value) continue;
    const digits = value.toString().padStart(token.decimals + 1, '0');
    const quantity = (digits.slice(0, -token.decimals) + '.' + digits.slice(-token.decimals)).replace(/0+$/, '').replace(/\.$/, '');
    const price = token.price === 'usd' ? 1 : token.price === 'mark' ? marks[token.asset] : prices[token.price];
    const usd = typeof price === 'number' && price > 0 && Number.isFinite(price * Number(quantity)) ? price * Number(quantity) : null;
    if (usd === null) result.partial = true;
    result.lines.push({ network: net.name, symbol: token.symbol, quantity, usd });
  }
  return result;
}

function scalar(part?: string) {
  const hex = part?.replace(/^0x/, '');
  if (!hex || !/^[0-9a-f]{1,64}$/i.test(hex)) throw Error('Signature unavailable');
  const n = BigInt('0x' + hex);
  if (n === 0n || n >= order) throw Error('Invalid signature');
  return n;
}

// A missing backup is different from an unavailable or unauthenticated one.
export async function readSavedBalance(client: Reader, organizationId: string, owner: string, signal: AbortSignal): Promise<SavedBalance | null> {
  if (signal.aborted) throw Error('Canceled');
  const signature = await client.signRawPayload({ organizationId, signWith: owner,
    encoding: 'PAYLOAD_ENCODING_HEXADECIMAL', hashFunction: 'HASH_FUNCTION_NO_OP', payload: recoveryDigest(owner) });
  const r = scalar(signature.r), s = scalar(signature.s);
  const candidates = [[2, s > order / 2n ? order - s : s], [1, s], [1, order - s]] as const;
  for (const [version, part] of candidates) {
    if (signal.aborted) throw Error('Canceled');
    const bytes = hexToBytes([r, part].map(n => n.toString(16).padStart(64, '0')).join(''));
    const secret = keccak_256(bytes);
    bytes.fill(0);
    const derive = (purpose: string) => hkdf(sha256, secret, utf8('gloam/recovery/v' + version), utf8(purpose), 32);
    const id = bytesToHex(derive('backup id'));
    const key = derive('backup key');
    secret.fill(0);
    try {
      const response = await fetch(host + '/api/recovery?id=' + id, { signal, cache: 'no-store', credentials: 'omit', redirect: 'error' });
      if (response.status === 404) {
        if ((await response.json())?.error?.message === 'No backup found.') continue;
        throw Error('Backup service unavailable');
      }
      if (!response.ok) throw Error('Backup unavailable');
      const blob = (await response.json())?.data?.c;
      if (typeof blob !== 'string' || blob.length > 600000 || signal.aborted) throw Error('Invalid backup');
      const raw = base64.decode(blob);

      // Only public market feeds. No addresses, holdings or symbols in requests.
      const feed = async (path: string) => {
        const controller = new AbortController();
        const cancel = () => controller.abort();
        const timeout = setTimeout(cancel, 8000);
        signal.addEventListener('abort', cancel);
        try {
          const res = await fetch(host + path, { signal: controller.signal, credentials: 'omit', redirect: 'error' });
          return res.ok ? await res.json() : {};
        } catch { return {}; }
        finally {
          clearTimeout(timeout);
          signal.removeEventListener('abort', cancel);
        }
      };
      const [prices, tokenMarks] = await Promise.all([feed('/api/markets'), feed('/api/token-marks')]);
      if (signal.aborted) throw Error('Canceled');
      const plain = gcm(key, raw.slice(0, 12), utf8(id)).decrypt(raw.slice(12));
      try {
        return summarize(plain, owner, prices ?? {}, tokenMarks?.marks ?? {});
      } finally { plain.fill(0); }
    } finally { key.fill(0); }
  }
  return null;
}

// A short-lived view of web Home for passkey and legacy backups. The
// browser receives only a random challenge. It signs the same fixed message
// to encrypt display rows. No wallet signature travels through a URL.
export async function createViewRequest(client: Reader, organizationId: string, owner: string) {
  if (!/^0x[0-9a-f]{40}$/i.test(owner)) throw Error('Invalid account');
  const request = bytesToHex(crypto.getRandomValues(new Uint8Array(32)));
  const message = ['Gloam mobile balance view v1', owner.toLowerCase(), request,
    'Encrypt one read-only balance snapshot for my phone. No payments or approvals.'].join('\n');
  const aad = utf8(message);
  const payload = bytesToHex(keccak_256(utf8('\x19Ethereum Signed Message:\n' + aad.length + message)));
  const sig = await client.signRawPayload({ organizationId, signWith: owner, payload,
    encoding: 'PAYLOAD_ENCODING_HEXADECIMAL', hashFunction: 'HASH_FUNCTION_NO_OP' });
  const r = scalar(sig.r), s = scalar(sig.s);
  const rs = hexToBytes([r, s > order / 2n ? order - s : s].map(n => n.toString(16).padStart(64, '0')).join(''));
  const key = sha256(rs);
  rs.fill(0);
  const expires = Date.now() + 180000;
  let active = true;
  const close = () => { active = false; key.fill(0); };
  return {
    url: host + '/app#gloam-view=' + request,
    close,
    receive(url: string): SavedBalance | null {
      const prefix = 'gloam://balance-sync#' + request + '.';
      if (!active || !url.startsWith(prefix)) return null;
      try {
        if (Date.now() > expires || url.length > prefix.length + 8192) throw Error('Expired or invalid view');
        const raw = base64urlnopad.decode(url.slice(prefix.length));
        const plain = gcm(key, raw.slice(0, 12), aad).decrypt(raw.slice(12));
        try {
          const { at, rows } = JSON.parse(bytesToUtf8(plain));
          if (!Number.isSafeInteger(at) || Math.abs(Date.now() - at) > 180000 ||
              !Array.isArray(rows) || !rows.length || rows.length > 100) throw Error('Invalid view');
          const lines = rows.map(([chain, symbol, quantity, usd]) => {
            const network = assets.find(n => n.id === chain)?.name;
            if (!network || typeof symbol !== 'string' || !/^[a-zA-Z0-9._$-]{1,32}$/.test(symbol) ||
                typeof quantity !== 'string' || !/^\d{1,78}(\.\d{1,36})?$/.test(quantity) ||
                (usd !== null && (!Number.isFinite(usd) || usd < 0))) throw Error('Invalid holding');
            return { network, symbol, quantity, usd };
          });
          return { owner, fromWeb: true, savedAt: at, partial: lines.some(l => l.usd == null), lines };
        } finally { plain.fill(0); }
      } finally { close(); }
    },
  };
}

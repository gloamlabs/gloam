/**
 * Sorting what the camera reads (src/money/scanned.ts): Gloam links, Gloam
 * addresses and names, and the payment URIs other wallets and exchanges print.
 *
 * Run: npx tsx scripts/selftest-scanned.mts
 */
const { readScanned, readChainScan } = await import('../src/money/scanned');

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, detail?: unknown) {
  if (ok) passed++;
  else {
    failed++;
    console.log(`FAIL ${name}`, detail ?? '');
  }
}
const is = (name: string, text: string, kind: string, out?: string, chainId?: number) => {
  const s = readScanned(text);
  check(name, s.kind === kind && (out === undefined || s.text === out) && (chainId === undefined || ('chainId' in s && s.chainId === chainId)), s);
};

const evm = '0x4c1D000000000000000000000000000000007e1a';
const usdc = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
const sol = '9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin';
const tag = 'gloamr1.MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE7x5Ag';

// Gloam's own
is('request link', 'https://www.gloam.trade/r#a8Kd93LmQ2', 'request');
is('request link without scheme', 'gloam.trade/r#a8Kd93LmQ2', 'request');
is('request link, # encoded', 'https://www.gloam.trade/r%23a8Kd93LmQ2', 'request');
is('claim link', 'https://www.gloam.trade/c#gloam1=abc', 'claim');
is('claim fragment', 'https://www.gloam.trade/#claim=gloam1=abc', 'claim');
is('bare claim code', 'gloam1=abcdef', 'claim');
is('gloam address', tag, 'to', tag);
is('gloam address, spaces around', `  ${tag}\n`, 'to', tag);
is('@name', '@Duke_01', 'to', '@duke_01');
check('a name too short is not a name', readScanned('@ab').kind === 'unknown');

// Other wallets and exchanges
is('plain 0x', evm, 'to', evm);
is('lowercase 0x', evm.toLowerCase(), 'to', evm.toLowerCase());
is('ethereum: uri', `ethereum:${evm}`, 'to', evm);
is('ethereum: uri with chain', `ethereum:${evm}@8453`, 'to', evm, 8453);
is('ethereum: pay- prefix', `ethereum:pay-${evm}@1?value=1e16`, 'to', evm, 1);
is('EIP-681 token transfer names the payee', `ethereum:${usdc}@8453/transfer?address=${evm}&uint256=2.5e6`, 'to', evm, 8453);
check('a transfer without a payee is not read', readScanned(`ethereum:${usdc}@8453/transfer?uint256=1`).kind === 'unknown');
is('solana: uri', `solana:${sol}?amount=1&spl-token=EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v`, 'to', sol);
is('plain solana address', sol, 'to', sol);

// Not payment codes
check('a website', readScanned('https://example.com/menu').kind === 'unknown');
check('a short 0x', readScanned('0x1234').kind === 'unknown');
check('wifi code', readScanned('WIFI:S:cafe;T:WPA;P:secret;;').kind === 'unknown');
check('empty', readScanned('   ').kind === 'unknown');

// The Solana and Starknet send sheets
const strk = '0x0469034c7ab03bd4b2ba0b4b56b6bd9c5e3a6e0fd9e3b3e4d1a1f6c0f3e2d1c0';
const strkUsdc = '0x033068f6539f8e6e6b131e6b2b814e6c34a5224bc66947c47dab9dfee93b35fb';
const base = { chainId: 8453, name: 'Base' };
const goes = (name: string, got: ReturnType<typeof readChainScan>, to: string) => check(name, 'to' in got && got.to === to, got);
const stops = (name: string, got: ReturnType<typeof readChainScan>, why: RegExp) => check(name, 'problem' in got && why.test(got.problem), got);
goes('solana: a plain address', readChainScan('solana', ` ${sol} `), sol);
goes('solana: a payment uri', readChainScan('solana', `solana:${sol}?amount=1`), sol);
goes('starknet: a plain address', readChainScan('starknet', strk), strk);
goes('starknet: a uri', readChainScan('starknet', `starknet:${strk}@SN_MAIN`), strk);
goes('starknet: a token transfer names the payee', readChainScan('starknet', `starknet:${strkUsdc}@0x534e5f4d41494e/transfer?recipient=${strk}&amount=1000000`), strk);
stops('starknet: a transfer without a payee is never the token', readChainScan('starknet', `starknet:${strkUsdc}/transfer?amount=1`), /isn't an address/);
stops('starknet: another call is not a payment', readChainScan('starknet', `starknet:${strkUsdc}/approve?recipient=${strk}`), /isn't an address/);
goes('cash out to Base: a 0x address', readChainScan('starknet', evm, base, [base]), evm);
goes('cash out to Base: a code for Base', readChainScan('starknet', `ethereum:${evm}@8453`, base, [base]), evm);
stops('cash out to Starknet: a code for Base', readChainScan('starknet', `ethereum:${evm}@8453`, null, [base]), /for Base\. Pick it/);
stops('cash out to Base: a code for another chain', readChainScan('starknet', `ethereum:${evm}@56`, base, [base]), /another network, not Base/);
stops('a claim link', readChainScan('solana', 'https://www.gloam.trade/c#gloam1=abc'), /claim link/);
stops('a request', readChainScan('solana', 'https://www.gloam.trade/r#a8Kd93LmQ2'), /main balance/);
stops('a name', readChainScan('starknet', '@duke_01'), /main balance/);
stops('a gloam address', readChainScan('solana', tag), /main balance/);
stops('a website', readChainScan('solana', 'https://example.com/menu'), /isn't an address/);
// Stellar: a wallet's code, a private address, and the link its code holds
const G = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
const gs1 = `gs1.${'Ab3_-'.repeat(334).slice(0, 1666)}.0123456789ab`;
const asked = `https://www.gloam.trade/app/vault?tab=move&mode=pay#xlmreq=${'7'.repeat(3100)}`;
goes('stellar: a plain address', readChainScan('stellar', ` ${G} `), G);
goes('stellar: a private address', readChainScan('stellar', gs1), gs1);
goes('stellar: a payment uri', readChainScan('stellar', `web+stellar:pay?destination=${G}&amount=5`), G);
goes('stellar: a payment link is the sheet to read', readChainScan('stellar', asked), asked);
stops('stellar: a code that needs a memo', readChainScan('stellar', `web+stellar:pay?destination=${G}&memo=12345`), /needs a memo/);
stops('stellar: a transaction to sign is not an address', readChainScan('stellar', 'web+stellar:tx?xdr=AAAA'), /isn't an address/);
stops('stellar: a gloam address', readChainScan('stellar', tag), /main balance, not from Stellar/);
stops('solana: a Stellar payment link', readChainScan('solana', asked), /private account on Stellar/);

// The sheet itself refuses an address of the wrong kind, so it is filled in and named there.
goes('an EVM address on Solana is left to the sheet', readChainScan('solana', evm), evm);

console.log(`scanned: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);

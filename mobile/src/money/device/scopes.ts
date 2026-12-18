// Display-only testnet scopes from web config, networks, tokens and SDK pq.
// Adding a row never enables spending. The signed list changes with this file.
import { digest } from '../../lib/phoneProtocol';
import { chainId, pool, usdc } from './approval';
export type Scope = Readonly<{ chainId: number; pool: string; asset: string }>;
export const baseScope: Scope = Object.freeze({ chainId, pool, asset: usdc });
export const keyOfScope = (s: Scope) => [s.chainId, s.pool, s.asset].join('/');
const scopes: Scope[] = [baseScope];
function register(chainId: number, pool: string, assets: string[]) {
  for (const asset of assets) scopes.push(Object.freeze({ chainId, pool, asset }));
}
register(46630, '0x72406d9597807a46f730d8b4fdbc5ac45dc1d740', [
  '0xc9f9c86933092bbbfff3ccb4b105a4a94bf3bd4e', // TSLA
  '0x5884ad2f920c162cfbbacc88c9c51aa75ec09e02', // AMZN
  '0x1fbe1a0e43594b3455993b5de5fd0a7a266298d0', // PLTR
  '0x3b8262a63d25f0477c4dde23f83cfe22cb768c93', // NFLX
  '0x71178bac73cbeb415514eb542a8995b82669778d', // AMD
]);
register(42431, '0x841dc046ea3cc842ba3a855731472c6eb0f2d5eb', [
  '0x20c0000000000000000000006a37da5c996874be', // OUSD
  '0x20c0000000000000000000000000000000000000', // PathUSD
  '0x20c0000000000000000000000000000000000001', // AlphaUSD
  '0x20c0000000000000000000000000000000000002', // BetaUSD
  '0x20c0000000000000000000000000000000000003', // ThetaUSD
]);
register(11155111, '0x465ebfcde1e384c7b1e8388e1afea95438c7a0ef', [
  '0x1c7d4b196cb0c7b01d743fbc6116a902379c7238', // USDC
  '0xfbb2a78cceeb415b00300925e464c3e44e6e06b0', // USDG
  '0xcac524bca292aaade2df8a05cc58f0a65b1b3bb9', // PYUSD
  '0x08210f9170f89ab7658f0b5e3ff39b0e03c594d4', // EURC
]);
register(84532, '0x39e28cde55cab798874746ac52cb4b5cc99a0194', [
  '0x036cbd53842c5426634e7929541ec2318f3dcf7e', // USDC
  '0x808456652fdb597867f38412077a9182bf77359f', // EURC
]);
export const testScopes = Object.freeze(scopes);
export const manifest = digest(JSON.stringify(testScopes.map(keyOfScope)));
export function validScope(scope: Scope, portfolio = false) {
  const matches = (s: Scope) => scope.chainId === s.chainId && scope.pool === s.pool && scope.asset === s.asset;
  return portfolio ? testScopes.some(matches) : matches(baseScope);
}

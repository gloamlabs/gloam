/**
 * A cash out from Stellar to another network: the exit's terms and the address
 * they make (cctp.ts says the whole flow). Shared by the browser, which proves
 * a cash out to that address, and the server, which works the address out again
 * and refuses anything that differs. Checked by scripts/selftest-stellar-cctp.mts
 * against the factory on testnet.
 */
import { Address, StrKey, hash, nativeToScVal, scValToNative, xdr } from "@stellar/stellar-sdk/base";
import { sha256 } from "@noble/hashes/sha2.js";
import { concatBytes, utf8ToBytes } from "@noble/hashes/utils.js";
import { bytesToHex, cctpRecipientProblem, forwardHook, hexToBytes, readForwardHook, type CctpSource } from "../cctp";
import { FEE_STEP, MAX_EXIT_FEE, UNIT, chainByDomain, type StellarCctp } from "./cctp";
import { toWord } from "./field";

/** Everything the exit's address is made of. `maxFee` in Stellar's units; the rest in hex. */
export type ExitTerms = { domain: number; recipient: string; maxFee: bigint; hook: string; salt: string };

/** What the factory's `address` and `send` take, in order. */
export function exitArgs(t: ExitTerms): xdr.ScVal[] {
  const bytes = (hex: string) => xdr.ScVal.scvBytes(hexToBytes(hex));
  return [xdr.ScVal.scvU32(t.domain), bytes(t.recipient), nativeToScVal(t.maxFee, { type: "i128" }), bytes(t.hook), bytes(t.salt)];
}

/** The exit's address for `t`, worked out here as the factory does. */
export function exitAddress(factory: string, passphrase: string, t: ExitTerms): string {
  const salt = hash(xdr.ScVal.scvVec(exitArgs(t)).toXDR());
  const preimage = xdr.HashIdPreimage.envelopeTypeContractId(
    new xdr.HashIdPreimageContractId({
      networkId: hash(new TextEncoder().encode(passphrase) as Buffer),
      contractIdPreimage: xdr.ContractIdPreimage.contractIdPreimageFromAddress(
        new xdr.ContractIdPreimageFromAddress({ address: Address.fromString(factory).toScAddress(), salt }),
      ),
    }),
  );
  return StrKey.encodeContract(hash(preimage.toXDR()));
}

/**
 * The salt of a cash out: from a key only this account derives and the note it
 * spends, which the vault's history shows. The same account finds it again on
 * any device, and nobody else can tell which account an exit is of.
 */
export function exitSalt(localKey: Uint8Array, nullifier: bigint): string {
  return bytesToHex(sha256(concatBytes(utf8ToBytes("gloam/stellar-exit/v1\n"), localKey, toWord(nullifier))));
}

/** The hook of a cash out to `dest`: Circle delivers it, and to Solana can open the owner's USDC account first. */
export const exitHook = (setupOwner?: Uint8Array | null) => bytesToHex(forwardHook(setupOwner));

// ------------------------------------------------------------------ on the wire

const WORD = /^0x[0-9a-f]{64}$/;

export const encodeExit = (t: ExitTerms) => ({ ...t, maxFee: String(t.maxFee) });
export type WireExit = ReturnType<typeof encodeExit>;

/** Terms off the wire (or this browser's store), or null when anything about them is malformed. */
export function parseExit(value: unknown): ExitTerms | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const { domain, recipient, maxFee, hook, salt } = value as Record<string, unknown>;
  if (typeof domain !== "number" || !Number.isInteger(domain) || domain < 0 || domain > 0xffffffff) return null;
  if (typeof recipient !== "string" || !WORD.test(recipient) || typeof salt !== "string" || !WORD.test(salt)) return null;
  if (typeof maxFee !== "string" || !/^[1-9][0-9]{0,18}$/.test(maxFee)) return null;
  if (typeof hook !== "string" || !/^0x([0-9a-f]{2}){1,128}$/.test(hook)) return null;
  return { domain, recipient, maxFee: BigInt(maxFee), hook, salt };
}

// ------------------------------------------------------------------ the rules

export type ExitCheck = { ok: true; dest: CctpSource; /** To Solana, the wallet Circle opens a USDC account for. */ setupOwner: string | null } | { ok: false; message: string };

/**
 * Whether `t` is a cash out Gloam makes: a listed network, a recipient the money
 * isn't lost at, exactly Circle's delivery hook, and a fee in range. The amounts
 * are checked where they are known. The page asks before it proves, the relay
 * before it sends.
 */
export function checkExit(t: ExitTerms, cctp: Pick<StellarCctp, "chains">): ExitCheck {
  const no = (message: string): ExitCheck => ({ ok: false, message });
  const dest = chainByDomain(cctp, t.domain);
  if (!dest) return no("Gloam doesn’t cash out to that network.");
  // An EVM address is 20 bytes: anything in the 12 before it is an account nobody holds.
  if (dest.kind === "evm" && BigInt(t.recipient) >= 1n << 160n) return no(`That isn’t an address on ${dest.name}.`);
  const problem = cctpRecipientProblem(dest, t.recipient);
  if (problem) return no(problem);
  const hook = readForwardHook(hexToBytes(t.hook));
  if (!hook || (hook.setupOwner && dest.kind !== "svm")) return no("Gloam’s relay doesn’t send this.");
  if (t.maxFee < FEE_STEP || t.maxFee > MAX_EXIT_FEE || t.maxFee % FEE_STEP !== 0n) return no("That transfer fee is out of range.");
  return { ok: true, dest, setupOwner: hook.setupOwner ? bytesToHex(hook.setupOwner) : null };
}

/** What a cash out of `gross` leaves at the exit after the vault's fee, or null when it doesn't come out whole and over Circle's fee. */
export function exitGets(gross: bigint, feeBps: number, maxFee: bigint): bigint | null {
  const net = gross - (gross * BigInt(feeBps)) / 10_000n;
  return net % UNIT === 0n && net > maxFee ? net : null;
}

// ------------------------------------------------------------------ finding one again

/**
 * The terms of the exit at `address`, for an account that has its salt and knows
 * where the money was going but not the fee of that day: every fee step is
 * tried, smallest first. Null when none makes that address.
 */
export async function findExit(
  input: { factory: string; passphrase: string; address: string; salt: string; to: readonly { domain: number; recipient: string; hook: string }[]; most?: bigint },
  pause: () => Promise<void> = () => new Promise((r) => setTimeout(r)),
): Promise<ExitTerms | null> {
  const most = input.most ?? MAX_EXIT_FEE;
  let tried = 0;
  for (let maxFee = FEE_STEP; maxFee <= most; maxFee += FEE_STEP) {
    for (const to of input.to) {
      const t = { ...to, maxFee, salt: input.salt };
      if (exitAddress(input.factory, input.passphrase, t) === input.address) return t;
    }
    if (++tried % 200 === 0) await pause();
  }
  return null;
}

// ------------------------------------------------------------------ what an exit holds

/** Where USDC's contract keeps a contract's balance. */
export function balanceKey(usdc: string, holder: string): xdr.LedgerKey {
  return xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({
      contract: Address.fromString(usdc).toScAddress(),
      key: xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("Balance"), Address.fromString(holder).toScVal()]),
      durability: xdr.ContractDataDurability.persistent,
    }),
  );
}

/** The holder and amount a ledger entry under balanceKey says, or null for anything else. */
export function readBalance(data: xdr.LedgerEntryData): { holder: string; amount: bigint } | null {
  try {
    if (data.type !== "contractData") return null;
    const key = scValToNative(data.value.key) as unknown[];
    const { amount } = scValToNative(data.value.val) as { amount?: unknown };
    return key[0] === "Balance" && typeof key[1] === "string" && typeof amount === "bigint" ? { holder: key[1], amount } : null;
  } catch {
    return null;
  }
}

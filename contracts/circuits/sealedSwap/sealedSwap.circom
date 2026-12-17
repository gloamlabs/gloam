pragma circom 2.1.6;

/**
 * Gloam sealed-size private swap (v0 circuit). RETIRED: no pool runs it.
 * sealedSwapVerifier is 0 on every testnet pool and the mainnet pools have no
 * sealed swap at all. The shipped sealed_swap zkey and SealedSwapVerifier.sol
 * were built from an older version of this file and carry none of the checks
 * below (contracts/SEALED_TRADE.md).
 *
 * Re-enabling it needs all of: a recompile of this file, new keys from a new
 * ceremony, a new verifier, the same bounds checked by the settlement contract
 * (rates of at most RATE_BITS bits, neither zero, assetIn != assetOut), the
 * swap solvency fix (audit H1) and an outside review of all of it.
 *
 * Spend one vault note (assetIn) → output note (assetOut) + change (assetIn).
 * Actual trade size is PRIVATE. Public only:
 *   root, nullifier, newCommitmentOut, newCommitmentChange,
 *   assetIn, assetOut, amountOutMin, rateIn, rateOut
 *
 * Rate: amountOut * rateOut === amountSwap * rateIn
 * (fixed public testnet rates / later oracle-bound).
 * amountOut >= amountOutMin (slippage floor, public).
 *
 * Public layout (for future DualProof / SealedSwap verifier): 9 signals
 *   [root, nullifier, newCOut, newCChange, assetIn, assetOut, amountOutMin, rateIn, rateOut]
 *
 * Does NOT yet call a DEX. Settlement contract must credit assetOut inventory.
 */

// merkle_poseidon pulls poseidon; add comparators once for GreaterEqThan
include "../common/merkle_poseidon.circom";
include "circomlib/circuits/comparators.circom";

// Kensho C2: every amount is below 2^128, so the conservation sum cannot wrap the field.
function MAX_AMOUNT_BITS() { return 128; }
// ZK-1: the rate product only means what it says if neither side can reach the field
// size r (about 2^253.6). A 128-bit amount times a 128-bit rate reaches 2^256, so two
// different products can be equal mod r: 1 unit in minted 2^127 units out. Rates are
// held to 96 bits, so each product is below 2^224 and the field equality is the
// integer equality. Keep MAX_AMOUNT_BITS() + RATE_BITS() <= 252 if either changes.
function RATE_BITS() { return 96; }

template SealedSwap(levels) {
    // ── public ──
    signal input root;
    signal input nullifier;
    signal input newCommitmentOut;
    signal input newCommitmentChange;
    signal input assetIn;
    signal input assetOut;
    signal input amountOutMin;
    signal input rateIn;
    signal input rateOut;

    // ── private ──
    signal input secretIn;
    signal input amountIn;
    signal input pathElements[levels];
    signal input pathIndices[levels];
    signal input secretOut;
    signal input amountOut;
    signal input secretChange;
    signal input amountChange;
    signal input amountSwap; // portion of amountIn sold

    // 1) Open spent note (assetIn)
    component commitIn = Poseidon(3);
    commitIn.inputs[0] <== secretIn;
    commitIn.inputs[1] <== amountIn;
    commitIn.inputs[2] <== assetIn;

    // 2) Nullifier
    component nullH = Poseidon(2);
    nullH.inputs[0] <== secretIn;
    nullH.inputs[1] <== commitIn.out;
    nullifier === nullH.out;

    // 3) Merkle membership
    component tree = MerkleTreeChecker(levels);
    tree.leaf <== commitIn.out;
    tree.root <== root;
    for (var i = 0; i < levels; i++) {
        tree.pathElements[i] <== pathElements[i];
        tree.pathIndices[i] <== pathIndices[i];
    }

    // 3b) Range-check every amount so no sum/product can wrap the field (C2).
    component rcIn = Num2Bits(MAX_AMOUNT_BITS());
    rcIn.in <== amountIn;
    component rcSwap = Num2Bits(MAX_AMOUNT_BITS());
    rcSwap.in <== amountSwap;
    component rcChange = Num2Bits(MAX_AMOUNT_BITS());
    rcChange.in <== amountChange;
    component rcOut = Num2Bits(MAX_AMOUNT_BITS());
    rcOut.in <== amountOut;

    // 3c) Range-check the public rate and floor signals too. An amountOutMin of
    //     2^252 or more defeats the GreaterEqThan(252) slippage floor, so it is held
    //     to 128 bits like the amounts. The rates are held to RATE_BITS (96): with
    //     128-bit rates the products in step 5 reach 2^256, above the field size, so
    //     two different products can be equal mod r and the check proves nothing
    //     (ZK-1). An earlier comment here said 128-bit rates kept the products from
    //     wrapping; they did not. The settlement contract still accepts uint128
    //     rates and must be held to the same 96 bits before any re-enable.
    assert(MAX_AMOUNT_BITS() + RATE_BITS() <= 252);
    component rcRateIn = Num2Bits(RATE_BITS());
    rcRateIn.in <== rateIn;
    component rcRateOut = Num2Bits(RATE_BITS());
    rcRateOut.in <== rateOut;
    component rcMin = Num2Bits(MAX_AMOUNT_BITS());
    rcMin.in <== amountOutMin;

    // 3e) A swap that trades something, at a real rate, between two assets. A zero
    //     rate makes one side of step 5 zero whatever the other holds: with rateOut
    //     = 0 and amountSwap = 0, any amountOut passed and the change took the whole
    //     input back, minting assetOut from nothing. assetIn == assetOut would let a
    //     rate other than 1:1 turn one asset into more of itself.
    component nzRateIn = IsZero();
    nzRateIn.in <== rateIn;
    nzRateIn.out === 0;
    component nzRateOut = IsZero();
    nzRateOut.in <== rateOut;
    nzRateOut.out === 0;
    component nzSwap = IsZero(); // amountSwap is range-checked above, so non-zero means > 0
    nzSwap.in <== amountSwap;
    nzSwap.out === 0;
    component sameAsset = IsZero();
    sameAsset.in <== assetIn - assetOut;
    sameAsset.out === 0;

    // 3d) Audit L1: forbid the zero secret on every note (a 0 secret makes the
    //     commitment/nullifier a public function of (amount, asset) → forgeable/linkable).
    component nzIn = IsZero();
    nzIn.in <== secretIn;
    nzIn.out === 0;
    component nzOut = IsZero();
    nzOut.in <== secretOut;
    nzOut.out === 0;
    component nzChg = IsZero();
    nzChg.in <== secretChange;
    nzChg.out === 0;

    // 4) Conservation of assetIn
    amountIn === amountSwap + amountChange;

    // 5) Fixed-rate swap: amountOut * rateOut === amountSwap * rateIn. Both products
    //    are below 2^(128+96) = 2^224 < r (3b, 3c), so this is equality of integers.
    signal lhs;
    signal rhs;
    lhs <== amountOut * rateOut;
    rhs <== amountSwap * rateIn;
    lhs === rhs;

    // 6) Slippage: amountOut >= amountOutMin (252-bit for wei-scale amounts)
    component gte = GreaterEqThan(252);
    gte.in[0] <== amountOut;
    gte.in[1] <== amountOutMin;
    gte.out === 1;

    // 7) Output note (assetOut)
    component commitOut = Poseidon(3);
    commitOut.inputs[0] <== secretOut;
    commitOut.inputs[1] <== amountOut;
    commitOut.inputs[2] <== assetOut;
    newCommitmentOut === commitOut.out;

    // 8) Change note (assetIn)
    component commitChg = Poseidon(3);
    commitChg.inputs[0] <== secretChange;
    commitChg.inputs[1] <== amountChange;
    commitChg.inputs[2] <== assetIn;
    newCommitmentChange === commitChg.out;
}

component main {
    public [
        root,
        nullifier,
        newCommitmentOut,
        newCommitmentChange,
        assetIn,
        assetOut,
        amountOutMin,
        rateIn,
        rateOut
    ]
} = SealedSwap(20);

import type { Extension } from "./nativeWallet";

// Keep install destinations independent of provider-supplied metadata. The
// icons in public/wallets are from these same Chrome Web Store listings.
const catalog = [
  {
    name: "Bramble",
    aliases: ["bramble", "bramblewallet", "bramblestarknetwallet"],
    icon: "/wallets/bramble.jpg",
    url: "https://chromewebstore.google.com/detail/bramble-starknet-wallet/jcfafpefcpcejehepoednnollpeenpop",
  },
  {
    name: "Ready X",
    // Ready X still announces the legacy Argent X provider id.
    aliases: ["readyx", "argentx", "readyxstarknetwallet"],
    icon: "/wallets/readyx.jpg",
    url: "https://chromewebstore.google.com/detail/ready-x-starknet-wallet/dlcobpjiigpikoobohmabehhmhfoodbb",
  },
  {
    name: "Braavos",
    aliases: ["braavos", "braavoswallet", "braavosbitcoinstarknetwallet"],
    icon: "/wallets/braavos.jpg",
    url: "https://chromewebstore.google.com/detail/braavos-bitcoin-starknet/jnlgamecbpmbajjfhmmmlhejkemejdma",
  },
];

function normalized(value: string) {
  return value.toLowerCase().replace(/^starknet[_-]/, "").replace(/[^a-z0-9]/g, "");
}

// Recompute on every discovery update, including late registration and
// removal. A catalog entry alone must never be used as a wallet provider.
export function missingStarknetWallets(wallets: readonly Extension[]) {
  const detected = new Set(wallets.flatMap(w => [normalized(w.id), normalized(w.name)]));
  return catalog.filter(entry => !entry.aliases.some(alias => detected.has(alias)));
}

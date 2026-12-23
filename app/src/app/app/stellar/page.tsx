import { notFound } from "next/navigation";
import StellarWallet from "./StellarWallet";

export const metadata = {
  title: "Stellar testnet", description: "Connect your public Stellar testnet account.", robots: { index: false },
};

export default function StellarPage() {
  if (process.env.NEXT_PUBLIC_STELLAR_TESTNET !== "1") notFound();
  return <StellarWallet />;
}

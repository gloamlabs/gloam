"use client";

import dynamic from "next/dynamic";
import { useDemo } from "@/lib/demo";

// Opened from the Gloam app's "Add this phone" link only, on any network picked:
// the private wallet belongs to the account, not to a network.
const AddPhoneFromLink = dynamic(() => import("./AddPhone").then((m) => m.AddPhoneFromLink), { ssr: false });

export function AddPhoneSlot() {
  return useDemo() ? null : <AddPhoneFromLink />;
}

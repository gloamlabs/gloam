import './polyfills.native';

import {
  AuthState,
  ClientState,
  OtpType,
  TurnkeyProvider,
  useTurnkey,
  WalletSource,
  type TurnkeyCallbacks,
  type TurnkeyProviderConfig,
  type Wallet,
} from '@turnkey/react-native-wallet-kit';

import { useMemo, useRef, type Context, type ReactNode } from 'react';

import { MONEY_SEND_LIVE } from '@/data/flags';
import { stellarAccess } from '@/lib/stellarAccess';
import { GasNotSent, sendSponsored, sponsorRefusedText, type SponsorClient } from '@/money/gasStation';

import { TURNKEY } from './config';
import { testContactBlocked } from './testContacts';
import { WalletOpenError, type AuthApi } from './types';

/** The same wallet name and account the web app looks for (oldest embedded wallet with an Ethereum account). */
const WALLET_NAME = 'Gloam wallet';
const ETHEREUM = {
  curve: 'CURVE_SECP256K1',
  pathFormat: 'PATH_FORMAT_BIP32',
  path: "m/44'/60'/0'/0/0",
  addressFormat: 'ADDRESS_FORMAT_ETHEREUM',
} as const;

/** Its Solana account, at the path gloam.trade uses (app/src/lib/turnkeySolana GLOAM_SOLANA_PATH). Never change it. */
const SOLANA = {
  curve: 'CURVE_ED25519',
  pathFormat: 'PATH_FORMAT_BIP32',
  path: "m/44'/501'/0'/0'",
  addressFormat: 'ADDRESS_FORMAT_SOLANA',
} as const;

/** What a new Gloam wallet is made with, as on the web. */
const newWallet = { customWallet: { walletName: WALLET_NAME, walletAccounts: [ETHEREUM, SOLANA] } };

const CONFIG: TurnkeyProviderConfig = {
  organizationId: TURNKEY.organizationId,
  authProxyConfigId: TURNKEY.authProxyConfigId,
  passkeyConfig: { rpId: TURNKEY.rpId },
  auth: {
    otp: { email: true },
    passkey: true,
    oauth: {
      appScheme: TURNKEY.appScheme,
      ...(TURNKEY.googleWebClientId ? { google: { redirectUri: 'https://oauth-redirect.turnkey.com', primaryClientId: { webClientId: TURNKEY.googleWebClientId } } } : {}),
      apple: { primaryClientId: { iosBundleId: TURNKEY.iosBundleId, ...(TURNKEY.appleServicesId ? { serviceId: TURNKEY.appleServicesId } : {}) } },
    },
    // A new person gets their Gloam wallet in the same step that makes their account.
    createSuborgParams: { emailOtpAuth: newWallet, oauth: newWallet, passkeyAuth: newWallet },
    autoRefreshSession: true,
  },
};

const CALLBACKS: TurnkeyCallbacks = {
  onError: () => console.warn('[Gloam] Wallet request failed'),
};

/** The Gloam wallet's address: the oldest embedded wallet with an Ethereum account, as on the web. */
function gloamWallet(wallets: Wallet[]) {
  const embedded = wallets
    .filter((w) => w.source === WalletSource.Embedded)
    .map((w) => ({ w, acct: w.accounts.find((a) => a.addressFormat === 'ADDRESS_FORMAT_ETHEREUM') }))
    .filter((x) => x.acct?.address);
  // Oldest first; a wallet with no creation time goes last, the same order as the web.
  const when = (x: (typeof embedded)[number]) => (x.w.createdAt?.seconds ? Number(x.w.createdAt.seconds) : Number.POSITIVE_INFINITY);
  embedded.sort((a, b) => when(a) - when(b));
  return embedded[0];
}

function gloamAddress(wallets: Wallet[]) {
  return gloamWallet(wallets)?.acct?.address ?? null;
}

function solanaOf(wallet: Wallet | undefined) {
  return wallet?.accounts.find((a) => a.addressFormat === SOLANA.addressFormat && a.path === SOLANA.path)?.address ?? null;
}

function Bridge({ ctx, children }: { ctx: Context<AuthApi>; children: ReactNode }) {
  const tk = useTurnkey();
  const otp = useRef<{ otpId: string; bundle: string; email: string } | null>(null);

  const api = useMemo<AuthApi>(() => {
    // Someone who signed up on the web before making a wallet gets one here.
    const ensureWallet = async () => {
      const wallets = await tk.refreshWallets();
      if (gloamAddress(wallets)) return;
      await tk.createWallet({ walletName: WALLET_NAME, accounts: [ETHEREUM, SOLANA] });
      await tk.refreshWallets();
    };
    const signedIn = tk.authState === AuthState.Authenticated;
    const wallet = signedIn && gloamWallet(tk.wallets)?.w;
    const organizationId = tk.session?.organizationId;
    const owner = signedIn ? gloamAddress(tk.wallets) : null;
    const client = tk.httpClient;
    const proxyOtp = tk.config?.auth?.otp;
    const length = Number(proxyOtp?.length);
    return {
      live: true,
      stellar: process.env.EXPO_PUBLIC_STELLAR_TESTNET === '1' && wallet && organizationId && tk.httpClient
        ? stellarAccess({
            id: organizationId + '/' + wallet.walletId,
            wallet, organizationId, client: tk.httpClient, refresh: tk.refreshWallets,
          })
        : undefined,
      address: owner,
      solanaAddress: wallet ? solanaOf(wallet) : null,
      openSolana: wallet
        ? async () => {
            // Read fresh: gloam.trade may have made it since this phone last looked.
            const mine = gloamWallet(await tk.refreshWallets())?.w;
            if (!mine) throw new Error('No Gloam wallet');
            const had = solanaOf(mine);
            if (had) return had;
            const [made] = await tk.createWalletAccounts({ walletId: mine.walletId, accounts: [SOLANA] });
            if (!made) throw new Error('No Solana address came back');
            await tk.refreshWallets().catch(() => undefined);
            return made;
          }
        : undefined,
      createView: owner && organizationId && client && tk.clientState === ClientState.Ready
        ? async () => (await import('@/lib/savedBalance')).createViewRequest(client, organizationId, owner)
        : undefined,
      readBalance: owner && organizationId && client && tk.clientState === ClientState.Ready
        ? async signal => (await import('@/lib/savedBalance')).readSavedBalance(client, organizationId, owner, signal)
        : undefined,
      otp: { length: Number.isInteger(length) && length >= 4 && length <= 12 ? length : 6, letters: proxyOtp?.alphanumeric === true },
      signedIn: tk.clientState === ClientState.Ready ? signedIn : null,
      startEmail: async (email) => {
        if (testContactBlocked(email)) throw new Error('Test contact email refused');
        const r = await tk.initOtp({ otpType: OtpType.Email, contact: email });
        otp.current = { otpId: r.otpId, bundle: r.otpEncryptionTargetBundle, email };
      },
      finishEmail: async (code) => {
        const o = otp.current;
        if (!o) throw new Error('No code was sent');
        await tk.completeOtp({ otpId: o.otpId, otpCode: code, otpEncryptionTargetBundle: o.bundle, contact: o.email, otpType: OtpType.Email });
        otp.current = null;
        try {
          await ensureWallet();
        } catch {
          throw new WalletOpenError();
        }
      },
      retryWallet: signedIn ? ensureWallet : undefined,
      apple: async () => {
        await tk.handleAppleOauth();
        await ensureWallet();
      },
      google: async () => {
        await tk.handleGoogleOauth();
        await ensureWallet();
      },
      signOut: async () => {
        await tk.logout();
      },
      signMessage: signedIn
        ? async (message) => {
            const walletAccount = gloamWallet(tk.wallets)?.acct;
            if (!walletAccount) throw new Error('No Gloam wallet');
            const sig = await tk.signMessage({ message, walletAccount, addEthereumPrefix: true });
            return { r: sig.r, s: sig.s };
          }
        : null,
      sendTransaction: signedIn && MONEY_SEND_LIVE
        ? async ({ unsignedTransaction, rpcUrl }) => {
            const walletAccount = gloamWallet(tk.wallets)?.acct;
            if (!walletAccount) throw new Error('No Gloam wallet');
            const hash = await tk.signAndSendTransaction({ unsignedTransaction, transactionType: 'TRANSACTION_TYPE_ETHEREUM', walletAccount, rpcUrl });
            return hash as `0x${string}`;
          }
        : null,
      // Delete account (Settings) checks the account is empty first, Solana and Starknet included.
      // Its wallets were never exported, so Turnkey deletes them with the account: the keys are gone for good.
      deleteAccount: signedIn
        ? async () => {
            await tk.deleteSubOrganization({ deleteWithoutExport: true });
            await tk.logout().catch(() => undefined);
          }
        : null,
      sendSponsored: signedIn && MONEY_SEND_LIVE
        ? async ({ chainId, to, data, value, coin }) => {
            const walletAccount = gloamWallet(tk.wallets)?.acct;
            const organizationId = tk.session?.organizationId;
            const client = tk.httpClient as unknown as SponsorClient | undefined;
            if (!walletAccount || !organizationId || !client) throw new GasNotSent(sponsorRefusedText(coin));
            return sendSponsored(client, { organizationId, chainId, from: walletAccount.address as `0x${string}`, to, data, value, coin });
          }
        : null,
    };
  }, [tk]);

  return <ctx.Provider value={api}>{children}</ctx.Provider>;
}

/** Turnkey's provider with Gloam's sign-in on top. Only loaded in a real build with ids set. */
export function TurnkeyAuth({ ctx, children }: { ctx: Context<AuthApi>; children: ReactNode }) {
  return (
    <TurnkeyProvider config={CONFIG} callbacks={CALLBACKS}>
      <Bridge ctx={ctx}>{children}</Bridge>
    </TurnkeyProvider>
  );
}

import { WalletAdapterNetwork } from '@solana/wallet-adapter-base';
import { ConnectionProvider, WalletProvider } from '@solana/wallet-adapter-react';
import { WalletModalProvider } from '@solana/wallet-adapter-react-ui';
import { PhantomWalletAdapter, SolflareWalletAdapter } from '@solana/wallet-adapter-wallets';
import { type ReactNode, useMemo } from 'react';

import '@solana/wallet-adapter-react-ui/styles.css';

export const CLUSTER = (import.meta.env.VITE_SOLANA_CLUSTER ??
  'mainnet-beta') as WalletAdapterNetwork;

/**
 * The RPC the browser talks to.
 *
 * This is a public value and will be read by anyone who opens devtools, so it
 * must be an endpoint you are happy to expose — not the same key the settler
 * uses. Give the frontend its own, rate-limited by origin.
 */
export const RPC_URL =
  import.meta.env.VITE_SOLANA_RPC_URL ?? 'https://api.mainnet-beta.solana.com';

export function Wallet({ children }: { children: ReactNode }) {
  // Phantom and Solflare cover the overwhelming majority, and both implement
  // the wallet standard, so new wallets appear without a code change.
  const wallets = useMemo(() => [new PhantomWalletAdapter(), new SolflareWalletAdapter()], []);

  return (
    <ConnectionProvider endpoint={RPC_URL} config={{ commitment: 'confirmed' }}>
      <WalletProvider wallets={wallets} autoConnect>
        <WalletModalProvider>{children}</WalletModalProvider>
      </WalletProvider>
    </ConnectionProvider>
  );
}

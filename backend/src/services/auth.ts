/**
 * Proving a wallet owns a certificate, without a transaction.
 *
 * Ownership lives in the database, so selling or claiming is authorised by the
 * holder signing a short plain-text message with their wallet. The message
 * names the action and the certificate and carries a timestamp, so a captured
 * signature cannot be replayed later or reused for a different certificate.
 */

import { ed25519 } from '@noble/curves/ed25519';
import { PublicKey } from '@solana/web3.js';

const MAX_AGE_MS = 5 * 60 * 1000;

export function actionMessage(action: 'sell' | 'claim', certId: number, issuedAt: number): string {
  return `Artefracts\nAction: ${action} certificate ${certId}\nIssued: ${issuedAt}`;
}

export function verifyAction(args: {
  action: 'sell' | 'claim';
  certId: number;
  owner: string;
  issuedAt: number;
  signature: string; // base64
}): void {
  const fail = (m: string) => {
    throw Object.assign(new Error(m), { statusCode: 401 });
  };
  if (Math.abs(Date.now() - args.issuedAt) > MAX_AGE_MS) fail('signature has expired — sign again');

  let ok = false;
  try {
    ok = ed25519.verify(
      Buffer.from(args.signature, 'base64'),
      new TextEncoder().encode(actionMessage(args.action, args.certId, args.issuedAt)),
      new PublicKey(args.owner).toBytes(),
    );
  } catch {
    ok = false;
  }
  if (!ok) fail('signature does not match this wallet');
}

import { useConnection, useWallet } from '@solana/wallet-adapter-react';
import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';

import { api, useCertificate, useDeskQuote } from '../lib/api';
import { buildTx, claimRedemptionIx } from '../lib/program';

export default function Certificate() {
  const { certId } = useParams<{ certId: string }>();
  const cert = useCertificate(certId);
  const quote = useDeskQuote(cert.data?.certId);
  const { connection } = useConnection();
  const { publicKey, sendTransaction } = useWallet();

  const [action, setAction] = useState<{ kind: 'none' | 'claiming' | 'selling'; message?: string }>({
    kind: 'none',
  });
  const [form, setForm] = useState({
    name: '',
    line1: '',
    line2: '',
    city: '',
    region: '',
    postcode: '',
    country: '',
    email: '',
  });
  const [showForm, setShowForm] = useState(false);

  const c = cert.data;
  const mine = Boolean(publicKey && c && c.owner === publicKey.toBase58());

  /**
   * Claiming is two steps, in this order, and the order is the point: the
   * certificate locks on-chain first, then we take the order. Locking at
   * dispatch instead would let someone order a card and sell the certificate to
   * the desk while it was being printed.
   */
  async function claim() {
    if (!publicKey || !c) return;
    try {
      setAction({ kind: 'claiming', message: 'Locking the certificate to its card…' });
      const tx = await buildTx(connection, publicKey, [
        claimRedemptionIx({ owner: publicKey, certId: BigInt(c.certId) }),
      ]);
      const sig = await sendTransaction(tx, connection);
      const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash('confirmed');
      await connection.confirmTransaction({ signature: sig, blockhash, lastValidBlockHeight }, 'confirmed');

      setAction({ kind: 'claiming', message: 'Locked. Placing your order…' });
      const order = await api.post<{ orderNo: number }>('/redeem', {
        certId: c.certId,
        owner: publicKey.toBase58(),
        lockSig: sig,
        address: {
          ...form,
          line2: form.line2 || undefined,
          region: form.region || undefined,
          email: form.email || undefined,
        },
      });
      setAction({ kind: 'none', message: `Order Nº ${order.orderNo} placed. Dispatch is next-day.` });
      cert.refetch();
    } catch (err) {
      setAction({
        kind: 'none',
        message: err instanceof Error ? err.message : 'The claim did not complete.',
      });
    }
  }

  async function sell() {
    if (!publicKey || !c) return;
    try {
      setAction({ kind: 'selling', message: 'The desk is paying…' });
      const r = await api.post<{ paid: string }>('/desk/sell', {
        certId: c.certId,
        seller: publicKey.toBase58(),
        // The desk pays into the seller's USDC account.
        sellerUsdc: (await import('../lib/program')).buyerUsdc(publicKey).toBase58(),
      });
      setAction({ kind: 'none', message: `Sold. $${r.paid} is in your wallet.` });
      cert.refetch();
    } catch (err) {
      setAction({
        kind: 'none',
        message: err instanceof Error ? err.message : 'The desk could not complete the purchase.',
      });
    }
  }

  if (cert.isLoading) return <p className="wrap empty mono">Reading the certificate…</p>;
  if (!c)
    return (
      <div className="wrap narrow empty">
        <h1 className="subhead">No such certificate</h1>
        <p>Certificate ids start at 1 and are issued in order. Check the number and try again.</p>
      </div>
    );

  return (
    <div className="wrap" style={{ paddingTop: 'var(--s-6)' }}>
      <div
        className="grid"
        style={{ gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 420px)', alignItems: 'start' }}
      >
        <div>
          {(c.slabUrl || c.imageUrl) && (
            <img
              src={c.slabUrl ?? c.imageUrl ?? ''}
              alt={c.title}
              style={{ width: '100%', display: 'block' }}
            />
          )}
        </div>

        <div className="stack">
          <div>
            <span className="eyebrow">Certificate</span>
            <h1 className="subhead title-italic" style={{ fontSize: 'var(--t-28)' }}>
              {c.title}
            </h1>
            <p className="mono dim" style={{ fontSize: 'var(--t-12)' }}>
              <Link to={`/w/${c.workId}`} className="bare brass">
                {c.workId}
              </Link>{' '}
              · serial {c.serial} of {c.editionCap} · cert {c.certId} · artwork {c.artworkId}
            </p>
          </div>

          <table>
            <tbody>
              <tr>
                <td className="dim">Class</td>
                <td className="num">
                  <span className={c.tierName === 'CROWN' ? 'chip chip-crown' : 'chip'}>
                    {c.grade ?? c.tierName}
                  </span>
                </td>
              </tr>
              <tr>
                <td className="dim">Mark</td>
                <td className="num">${c.mark}</td>
              </tr>
              <tr>
                <td className="dim">Desk bid</td>
                <td className="num brass">${c.deskBid}</td>
              </tr>
              <tr>
                <td className="dim">Value at mint</td>
                <td className="num">${c.mintValue}</td>
              </tr>
              <tr>
                <td className="dim">Holder</td>
                <td className="num" style={{ fontSize: 'var(--t-12)' }}>
                  {c.owner.slice(0, 6)}…{c.owner.slice(-6)}
                </td>
              </tr>
              <tr>
                <td className="dim">On-chain record</td>
                <td className="num" style={{ fontSize: 'var(--t-12)' }}>
                  {c.onChain.verified ? 'verified' : 'not found'}
                </td>
              </tr>
            </tbody>
          </table>

          <p className="risk">
            <Link to={`/verify/${c.drawId}`} className="bare brass">
              Verify the draw that produced this →
            </Link>
          </p>

          {c.redeemed ? (
            <div className="panel">
              <h3 className="eyebrow lot">Claimed</h3>
              <p style={{ fontSize: 'var(--t-14)' }}>
                This certificate is locked to its physical card, permanently. It cannot be sold to
                the desk or transferred again. Provenance only means something if the record and the
                object cannot separate.
              </p>
              {c.order && (
                <p className="mono risk">
                  Order Nº {c.order.orderNo} · {c.order.status}
                </p>
              )}
            </div>
          ) : mine ? (
            <div className="panel">
              <h3 className="eyebrow">Your options</h3>

              {action.message && (
                <p style={{ fontSize: 'var(--t-14)', color: 'var(--brass-lit)' }}>{action.message}</p>
              )}

              <div className="row" style={{ marginTop: 'var(--s-3)' }}>
                <button onClick={sell} disabled={action.kind !== 'none' || !quote.data?.sellable}>
                  Sell to desk — ${quote.data?.bid ?? c.deskBid}
                </button>
                <button onClick={() => setShowForm((s) => !s)} disabled={action.kind !== 'none'}>
                  Claim the card
                </button>
              </div>

              <p className="risk" style={{ marginTop: 'var(--s-3)' }}>
                The desk pays {quote.data?.bidPct ?? '80%'} of mark, immediately, with no fee to you.
                Claiming the card is irreversible: $25 covers the card, case, chip, signed COA and
                worldwide postage — import duty excluded.
              </p>

              {showForm && (
                <div className="stack" style={{ marginTop: 'var(--s-4)' }}>
                  <hr className="rule" style={{ margin: 0 }} />
                  {(
                    [
                      ['name', 'Name'],
                      ['line1', 'Address line 1'],
                      ['line2', 'Address line 2 (optional)'],
                      ['city', 'City'],
                      ['region', 'Region (optional)'],
                      ['postcode', 'Postcode'],
                      ['country', 'Country code (2 letters)'],
                      ['email', 'Email (optional)'],
                    ] as const
                  ).map(([key, label]) => (
                    <div key={key}>
                      <label htmlFor={key}>{label}</label>
                      <input
                        id={key}
                        value={form[key]}
                        maxLength={key === 'country' ? 2 : 200}
                        onChange={(e) =>
                          setForm((f) => ({
                            ...f,
                            [key]: key === 'country' ? e.target.value.toUpperCase() : e.target.value,
                          }))
                        }
                      />
                    </div>
                  ))}
                  <button
                    className="primary"
                    onClick={claim}
                    disabled={
                      action.kind !== 'none' ||
                      !form.name ||
                      !form.line1 ||
                      !form.city ||
                      !form.postcode ||
                      form.country.length !== 2
                    }
                  >
                    Lock and order
                  </button>
                  <p className="risk">
                    Signing locks the certificate on-chain before the order is taken. That ordering
                    is deliberate — otherwise a card could be printed for a certificate that had
                    already been sold.
                  </p>
                </div>
              )}
            </div>
          ) : (
            <p className="risk">
              This certificate belongs to another wallet. Connect the holding wallet to sell or
              claim it.
            </p>
          )}
        </div>
      </div>

      <style>{`
        @media (max-width: 860px) {
          .wrap > .grid { grid-template-columns: minmax(0, 1fr) !important; }
        }
      `}</style>
    </div>
  );
}

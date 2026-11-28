import { useConnection, useWallet } from '@solana/wallet-adapter-react';
import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';

import { Fracture } from '../components/Fracture';
import { WallLabel } from '../components/WallLabel';
import { useVerify } from '../lib/api';
import { buildTx, MACHINE_ID, refundIx } from '../lib/program';

const SETTLE_DEADLINE = 600; // seconds

export default function Pull() {
  const { drawId } = useParams<{ drawId: string }>();
  const verify = useVerify(drawId);
  const { connection } = useConnection();
  const { publicKey, sendTransaction } = useWallet();

  const [age, setAge] = useState(0);
  const [refund, setRefund] = useState<{ state: 'idle' | 'signing' | 'done'; message?: string }>({
    state: 'idle',
  });

  const settled = verify.data?.status === 'settled';
  const openedAt = verify.data?.openedAt;

  useEffect(() => {
    if (settled || !openedAt) return;
    const started = new Date(openedAt).getTime();
    const tick = () => setAge(Math.floor((Date.now() - started) / 1000));
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [settled, openedAt]);

  const result = verify.data?.result;
  const image = result?.workId
    ? `${import.meta.env.VITE_ASSET_BASE ?? ''}/slabs/${result.workId}.webp`
    : '';

  async function reclaim() {
    if (!publicKey || !drawId) return;
    try {
      setRefund({ state: 'signing' });
      const tx = await buildTx(connection, publicKey, [
        refundIx({ buyer: publicKey, machineId: MACHINE_ID, drawId: BigInt(drawId) }),
      ]);
      const sig = await sendTransaction(tx, connection);
      const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash('confirmed');
      await connection.confirmTransaction({ signature: sig, blockhash, lastValidBlockHeight }, 'confirmed');
      setRefund({ state: 'done', message: sig });
    } catch (err) {
      setRefund({
        state: 'idle',
        message: err instanceof Error ? err.message : 'The refund did not go through.',
      });
    }
  }

  // ---------------------------------------------------------------- refunded

  if (refund.state === 'done' || verify.data?.status === 'Refunded') {
    return (
      <div className="wrap narrow" style={{ padding: 'var(--s-7) var(--gutter)', textAlign: 'center' }}>
        <h1 className="display" style={{ fontSize: 'var(--t-44)' }}>
          Refunded
        </h1>
        <p className="light dim">
          Your payment is back in your wallet. You did that yourself, on-chain, without needing
          anything from us — which is how it is supposed to work.
        </p>
        {refund.message && <p className="seal">{refund.message}</p>}
        <p style={{ marginTop: 'var(--s-5)' }}>
          <Link to="/cabinet">Back to the cabinet</Link>
        </p>
      </div>
    );
  }

  // --------------------------------------------------------- past the deadline

  if (!settled && age >= SETTLE_DEADLINE) {
    return (
      <div className="wrap narrow" style={{ padding: 'var(--s-7) var(--gutter)' }}>
        <div className="panel panel-alarm">
          <h1 className="subhead" style={{ color: 'var(--lot)' }}>
            This draw did not settle
          </h1>
          <p>
            We failed to reveal the seed within ten minutes, so your box never opened. That is our
            failure, not yours, and you do not have to wait for us to fix it: the button below calls
            the program directly and returns your payment. Only you can sign it.
          </p>
          <p className="risk mono">
            Draw {drawId} · opened {Math.floor(age / 60)} minutes ago
          </p>
          {refund.message && <p style={{ color: 'var(--lot)', fontSize: 'var(--t-14)' }}>{refund.message}</p>}
          <button
            className="primary"
            onClick={reclaim}
            disabled={refund.state === 'signing' || !publicKey}
            style={{ marginTop: 'var(--s-3)' }}
          >
            {!publicKey
              ? 'Connect the wallet that paid'
              : refund.state === 'signing'
                ? 'Waiting for your signature'
                : 'Reclaim my payment'}
          </button>
        </div>
      </div>
    );
  }

  // ------------------------------------------------------------ the sequence

  return (
    <div style={{ minHeight: '100vh', display: 'grid', gridTemplateRows: 'auto 1fr auto' }}>
      <div className="wrap" style={{ paddingTop: 'var(--s-4)' }}>
        <Link to="/vault" className="bare dim mono" style={{ fontSize: 'var(--t-12)' }}>
          ← Vault
        </Link>
      </div>

      {!settled ? (
        <div className="vitrine">
          <div style={{ textAlign: 'center' }}>
            <p className="eyebrow">Breaking the seal</p>
            <p className="mono dim" style={{ fontSize: 'var(--t-12)', marginTop: 'var(--s-3)' }}>
              draw {drawId} · {age}s
            </p>
            <p className="dim" style={{ maxWidth: 380, margin: 'var(--s-4) auto 0', fontSize: 'var(--t-14)' }}>
              The seed is still secret. Once it is revealed it must hash to the commitment that was
              published before you opened this box — otherwise the program refuses it.
            </p>
          </div>
        </div>
      ) : (
        <Fracture imageUrl={image} drawId={Number(drawId)} settled>
          <div style={{ display: 'grid', gap: 'var(--s-4)' }}>
            <WallLabel
              title={result?.title ?? 'Untitled'}
              medium="Fresco on panel, tokenised"
              dimensions={`One share of ${result?.serial ? `№${result.serial}` : 'the edition'}`}
              lotNumber={result?.workId ?? ''}
              tier={result?.tierName}
            />

            {/* The share count, last and quietest. */}
            <p className="mono dim" style={{ fontSize: 'var(--t-12)' }}>
              1 share · serial {result?.serial} · {result?.tierName}
            </p>

            <div className="row" style={{ gap: 'var(--s-4)' }}>
              <Link to="/vault" className="bare">
                Keep it
              </Link>
              <Link to={`/w/${result?.workId}`} className="bare">
                See the work
              </Link>
              <Link to={`/verify/${drawId}`} className="bare brass">
                Verify this draw
              </Link>
            </div>
          </div>
        </Fracture>
      )}

      <div className="wrap" style={{ paddingBottom: 'var(--s-5)', textAlign: 'center' }}>
        <p className="risk">
          {settled
            ? 'Every input to this result is on-chain and will stay there. You can reproduce it without us.'
            : 'If this takes more than ten minutes you will be able to reclaim your payment yourself.'}
        </p>
      </div>
    </div>
  );
}

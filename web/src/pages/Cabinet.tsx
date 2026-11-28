import { useConnection, useWallet } from '@solana/wallet-adapter-react';
import { useWalletModal } from '@solana/wallet-adapter-react-ui';
import { useCallback, useEffect, useReducer, useState } from 'react';
import { useNavigate } from 'react-router-dom';

import { OddsTable } from '../components/OddsTable';
import { useMachine } from '../lib/api';
import {
  buildTx,
  freshClientSeed,
  MACHINE_ID,
  openBoxIx,
  readDrawCount,
  readUsdcBalance,
  toHex,
} from '../lib/program';

/**
 * Opening a box as an explicit state machine.
 *
 * Approve → open → settle → reveal has more failure branches than chained
 * promises enumerate honestly: a rejected signature, an insufficient balance,
 * a missing token account, a blockhash that expired, a draw id that another
 * buyer took first. Each of those is a distinct state with its own copy, and
 * the buyer is never left without a status line.
 */
type State =
  | { step: 'idle' }
  | { step: 'checking' }
  | { step: 'signing' }
  | { step: 'confirming'; drawId: bigint }
  | { step: 'opened'; drawId: bigint }
  | { step: 'error'; message: string; recoverable: boolean };

type Action =
  | { type: 'check' }
  | { type: 'sign' }
  | { type: 'confirm'; drawId: bigint }
  | { type: 'opened'; drawId: bigint }
  | { type: 'fail'; message: string; recoverable?: boolean }
  | { type: 'reset' };

function reducer(_: State, a: Action): State {
  switch (a.type) {
    case 'check':
      return { step: 'checking' };
    case 'sign':
      return { step: 'signing' };
    case 'confirm':
      return { step: 'confirming', drawId: a.drawId };
    case 'opened':
      return { step: 'opened', drawId: a.drawId };
    case 'fail':
      return { step: 'error', message: a.message, recoverable: a.recoverable ?? true };
    case 'reset':
      return { step: 'idle' };
  }
}

const STATUS: Record<State['step'], string> = {
  idle: 'Ready',
  checking: 'Checking your balance',
  signing: 'Waiting for your signature',
  confirming: 'Confirming on Solana',
  opened: 'Open',
  error: 'Stopped',
};

export default function Cabinet() {
  const machine = useMachine();
  const navigate = useNavigate();
  const { connection } = useConnection();
  const { publicKey, sendTransaction, connected } = useWallet();
  const { setVisible } = useWalletModal();

  const [state, dispatch] = useReducer(reducer, { step: 'idle' });
  const [clientSeed, setClientSeed] = useState<Uint8Array>(() => freshClientSeed());
  const [balance, setBalance] = useState<bigint | null>(null);

  useEffect(() => {
    if (!publicKey) {
      setBalance(null);
      return;
    }
    readUsdcBalance(connection, publicKey).then(setBalance).catch(() => setBalance(null));
  }, [connection, publicKey]);

  const open = useCallback(async () => {
    if (!publicKey) {
      setVisible(true);
      return;
    }
    const m = machine.data;
    if (!m) return;

    try {
      dispatch({ type: 'check' });

      const price = BigInt(m.priceBase);
      const have = await readUsdcBalance(connection, publicKey);
      if (have === null) {
        dispatch({
          type: 'fail',
          message:
            'You have no USDC account on Solana yet. Send yourself any amount of USDC and it ' +
            'will be created automatically, then try again.',
        });
        return;
      }
      if (have < price) {
        dispatch({
          type: 'fail',
          message: `A box costs $${m.price}. Your USDC balance is $${(Number(have) / 1e6).toFixed(2)}.`,
        });
        return;
      }

      const count = await readDrawCount(connection, MACHINE_ID);
      const drawId = count + 1n;

      const tx = await buildTx(connection, publicKey, [
        openBoxIx({ buyer: publicKey, machineId: MACHINE_ID, nextDrawId: drawId, clientSeed }),
      ]);

      dispatch({ type: 'sign' });
      const sig = await sendTransaction(tx, connection);

      dispatch({ type: 'confirm', drawId });
      const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash('confirmed');
      await connection.confirmTransaction(
        { signature: sig, blockhash, lastValidBlockHeight },
        'confirmed',
      );

      dispatch({ type: 'opened', drawId });
      // Straight into the reveal. The settler is already watching.
      navigate(`/pull/${drawId}`);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);

      if (/User rejected|rejected the request/i.test(message)) {
        dispatch({ type: 'fail', message: 'You cancelled the signature. Nothing was charged.' });
        return;
      }
      if (/already in use|custom program error: 0x0/i.test(message)) {
        // Another buyer took that draw id between our read and our send.
        dispatch({
          type: 'fail',
          message: 'Someone else opened a box in the same moment. Try again — nothing was charged.',
        });
        return;
      }
      if (/blockhash not found|block height exceeded/i.test(message)) {
        dispatch({
          type: 'fail',
          message: 'The transaction expired before it landed. Nothing was charged. Try again.',
        });
        return;
      }
      dispatch({ type: 'fail', message });
    }
  }, [publicKey, machine.data, connection, clientSeed, sendTransaction, navigate, setVisible]);

  const m = machine.data;
  const busy = state.step === 'checking' || state.step === 'signing' || state.step === 'confirming';

  return (
    <div className="wrap" style={{ paddingTop: 'var(--s-6)' }}>
      <h1 className="display" style={{ fontSize: 'var(--t-44)' }}>
        The cabinet
      </h1>

      {machine.isError && (
        <p className="panel panel-alarm" style={{ marginTop: 'var(--s-4)' }}>
          The cabinet could not be read. The machine may be between configurations — the odds are
          on-chain, so nothing is lost. Try again shortly.
        </p>
      )}

      {m && (
        <div
          className="grid"
          style={{
            gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 360px)',
            marginTop: 'var(--s-5)',
            alignItems: 'start',
          }}
        >
          {/* The case */}
          <div className="case">
            <div className="between">
              <h2 className="subhead">{m.name}</h2>
              <span className="mono" style={{ fontSize: 'var(--t-28)' }}>
                ${m.price}
              </span>
            </div>
            <hr className="rule rule-brass" style={{ margin: 'var(--s-3) 0' }} />

            <OddsTable
              oddsPpm={m.oddsPpm}
              pools={m.pools}
              ev={m.publishedEv.display}
              price={m.price}
              version={m.version}
            />
          </div>

          {/* Seed, status, and the button */}
          <div className="stack">
            <div className="panel">
              <h3 className="eyebrow">Your seed</h3>
              <p className="dim" style={{ fontSize: 'var(--t-14)' }}>
                Mixed into the result. We cannot predict your draw, and neither can you.
              </p>
              <p className="seal" style={{ marginBottom: 'var(--s-2)' }}>
                {toHex(clientSeed)}
              </p>
              <button className="quiet" onClick={() => setClientSeed(freshClientSeed())} disabled={busy}>
                Randomise
              </button>

              <hr className="rule" style={{ margin: 'var(--s-3) 0' }} />

              <h3 className="eyebrow">Server commitment</h3>
              <p className="dim" style={{ fontSize: 'var(--t-14)' }}>
                Published before your draw. The revealed seed must hash to exactly this.
              </p>
              <p className="seal">{m.fairness.commitment ?? 'not committed'}</p>
              {m.fairness.seedsRemaining !== null && (
                <p className="risk mono">{m.fairness.seedsRemaining.toLocaleString()} seals remaining</p>
              )}
            </div>

            <div className="panel">
              <div className="between">
                <span className="eyebrow">Status</span>
                <span className="mono" style={{ fontSize: 'var(--t-12)' }}>
                  {STATUS[state.step]}
                </span>
              </div>

              {balance !== null && (
                <p className="risk mono" style={{ marginTop: 'var(--s-2)' }}>
                  Your balance: ${(Number(balance) / 1e6).toFixed(2)} USDC
                </p>
              )}

              {state.step === 'error' && (
                <p
                  style={{
                    marginTop: 'var(--s-3)',
                    fontSize: 'var(--t-14)',
                    color: 'var(--lot)',
                    borderLeft: '1px solid var(--lot)',
                    paddingLeft: 'var(--s-3)',
                  }}
                >
                  {state.message}
                </p>
              )}

              <button
                className="primary"
                style={{ width: '100%', marginTop: 'var(--s-3)' }}
                disabled={busy || !m.active}
                onClick={state.step === 'error' ? () => dispatch({ type: 'reset' }) : open}
              >
                {!m.active
                  ? 'Restocking'
                  : !connected
                    ? 'Connect a wallet'
                    : state.step === 'error'
                      ? 'Try again'
                      : busy
                        ? STATUS[state.step]
                        : `Open a box — $${m.price}`}
              </button>

              <p className="risk" style={{ marginTop: 'var(--s-3)' }}>
                If we fail to settle your draw within ten minutes, you can reclaim your payment
                yourself by calling <span className="mono">refund_unsettled</span> — it needs no
                permission from us, and it works whether or not we are awake.
              </p>
            </div>
          </div>
        </div>
      )}

      <style>{`
        @media (max-width: 860px) {
          .wrap > .grid { grid-template-columns: minmax(0, 1fr) !important; }
        }
      `}</style>
    </div>
  );
}

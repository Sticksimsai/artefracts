import { useConnection, useWallet } from '@solana/wallet-adapter-react';
import { useWalletModal } from '@solana/wallet-adapter-react-ui';
import { useCallback, useEffect, useReducer, useState } from 'react';
import { useNavigate } from 'react-router-dom';

import { OddsTable } from '../components/OddsTable';
import { PublicKey } from '@solana/web3.js';

import { api, useMachine } from '../lib/api';
import { buildBoxPayment, freshClientSeed, readUsdcBalance, toHex } from '../lib/pay';

/**
 * Opening a box as an explicit state machine.
 *
 * Pay → confirm → register has more failure branches than chained promises
 * enumerate honestly: a rejected signature, an insufficient balance, a missing
 * token account, a blockhash that expired, a payment that landed but could not
 * be registered. Each is a distinct state with its own copy, and the buyer is
 * never left without a status line.
 */
type State =
  | { step: 'idle' }
  | { step: 'checking' }
  | { step: 'signing' }
  | { step: 'confirming' }
  | { step: 'registering'; signature: string }
  | { step: 'opened' }
  | { step: 'error'; message: string; recoverable: boolean };

type Action =
  | { type: 'check' }
  | { type: 'sign' }
  | { type: 'confirm' }
  | { type: 'register'; signature: string }
  | { type: 'opened' }
  | { type: 'fail'; message: string; recoverable?: boolean }
  | { type: 'reset' };

function reducer(_: State, a: Action): State {
  switch (a.type) {
    case 'check':
      return { step: 'checking' };
    case 'sign':
      return { step: 'signing' };
    case 'confirm':
      return { step: 'confirming' };
    case 'register':
      return { step: 'registering', signature: a.signature };
    case 'opened':
      return { step: 'opened' };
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
  registering: 'Payment landed — opening your box',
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

  const mint = machine.data ? new PublicKey(machine.data.usdcMint) : null;
  const mintKey = machine.data?.usdcMint;

  useEffect(() => {
    if (!publicKey || !mintKey) {
      setBalance(null);
      return;
    }
    readUsdcBalance(connection, publicKey, new PublicKey(mintKey)).then(setBalance).catch(() => setBalance(null));
  }, [connection, publicKey, mintKey]);

  const open = useCallback(async () => {
    if (!publicKey) {
      setVisible(true);
      return;
    }
    const m = machine.data;
    if (!m || !mint) return;
    if (!m.payTo) {
      dispatch({ type: 'fail', message: 'The cabinet has no payment address configured yet.' });
      return;
    }

    let signature: string | null = null;
    try {
      dispatch({ type: 'check' });

      const price = BigInt(m.priceBase);
      const have = await readUsdcBalance(connection, publicKey, mint);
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

      const tx = await buildBoxPayment({
        conn: connection,
        buyer: publicKey,
        payTo: new PublicKey(m.payTo),
        mint,
        priceBase: price,
        clientSeed,
      });

      dispatch({ type: 'sign' });
      signature = await sendTransaction(tx, connection);

      dispatch({ type: 'confirm' });
      const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash('confirmed');
      await connection.confirmTransaction({ signature, blockhash, lastValidBlockHeight }, 'confirmed');

      // Tell the backend. If this fails the payment is not lost — the settler
      // also watches the treasury account and will find it — so retry a few
      // times before saying so.
      dispatch({ type: 'register', signature });
      let drawId: number | null = null;
      for (let attempt = 0; attempt < 6 && drawId === null; attempt++) {
        try {
          drawId = (await api.post<{ drawId: number }>('/boxes', { signature })).drawId;
        } catch {
          await new Promise((r) => setTimeout(r, 1500));
        }
      }
      if (drawId === null) {
        dispatch({
          type: 'fail',
          recoverable: false,
          message:
            'Your payment went through but we could not open the box from this page. It will be ' +
            'picked up automatically within a minute and appear in your vault; if it cannot be ' +
            `drawn it is refunded. Payment: ${signature}`,
        });
        return;
      }

      dispatch({ type: 'opened' });
      navigate(`/pull/${drawId}`);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);

      if (/User rejected|rejected the request/i.test(message)) {
        dispatch({ type: 'fail', message: 'You cancelled the signature. Nothing was charged.' });
        return;
      }
      if (!signature && /blockhash not found|block height exceeded/i.test(message)) {
        dispatch({
          type: 'fail',
          message: 'The transaction expired before it landed. Nothing was charged. Try again.',
        });
        return;
      }
      dispatch({
        type: 'fail',
        message: signature
          ? `Something went wrong after you signed. Check your wallet before paying again. Payment: ${signature}`
          : message,
      });
    }
  }, [publicKey, machine.data, mint, connection, clientSeed, sendTransaction, navigate, setVisible]);

  const m = machine.data;
  const busy =
    state.step === 'checking' ||
    state.step === 'signing' ||
    state.step === 'confirming' ||
    state.step === 'registering';

  return (
    <div className="wrap" style={{ paddingTop: 'var(--s-6)' }}>
      <h1 className="display" style={{ fontSize: 'var(--t-44)' }}>
        The cabinet
      </h1>

      {machine.isError && (
        <p className="panel panel-alarm" style={{ marginTop: 'var(--s-4)' }}>
          The cabinet could not be read. Nothing has been charged. Try again shortly.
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
                Published before your draw. The revealed seed must hash to exactly this, and the
                chain it belongs to was committed on-chain before the first box was sold.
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
                Opening a box is a plain USDC transfer with your seed in its memo. If your draw
                cannot be settled within ten minutes, the payment is sent back to your wallet
                automatically.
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

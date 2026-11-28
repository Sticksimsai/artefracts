/**
 * The verifier. A trust artefact — it should read like documentation, not
 * marketing.
 *
 * Every computation on this page happens in the browser, using keccak from a
 * public library. It does not call our API to verify anything. That is the
 * entire point: you should not have to trust our server, or even this website.
 */

import { keccak_256 } from '@noble/hashes/sha3';
import { useEffect, useMemo, useState } from 'react';
import { useParams } from 'react-router-dom';

import { useMachine, useVerify } from '../lib/api';

function hexToBytes(s: string): Uint8Array | null {
  const clean = s.trim().replace(/^0x/, '');
  if (!/^[0-9a-fA-F]{64}$/.test(clean)) return null;
  return Uint8Array.from(clean.match(/../g)!.map((h) => parseInt(h, 16)));
}

function bytesToHex(b: Uint8Array): string {
  return '0x' + Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
}

const SNIPPET = `import { keccak_256 } from '@noble/hashes/sha3';

const hex = (s) => Uint8Array.from(
  s.replace(/^0x/, '').match(/../g).map(h => parseInt(h, 16)));

export function verify({ serverSeed, clientSeed, priorCommitment, drawId, oddsPpm }) {
  const seed = hex(serverSeed);

  // 1. The seal. keccak(serverSeed) must equal the commitment published
  //    before your box was opened. If this fails nothing else matters.
  const seal = keccak_256(seed);
  const sealValid = Buffer.from(seal).toString('hex')
    === priorCommitment.replace(/^0x/, '');

  // 2. The outcome.
  const id = new Uint8Array(8);
  new DataView(id.buffer).setBigUint64(0, BigInt(drawId), false);
  const input = new Uint8Array(72);
  input.set(seed, 0);
  input.set(hex(clientSeed), 32);
  input.set(id, 64);
  const entropy = keccak_256(input);

  const roll = new DataView(entropy.buffer, 0, 4).getUint32(0, false) % 1_000_000;
  let acc = 0, tier = null;
  for (let t = 0; t < oddsPpm.length; t++) {
    acc += oddsPpm[t];
    if (roll < acc) { tier = t; break; }
  }
  return { sealValid, roll, tier };
}`;

export default function Verify() {
  const { drawId } = useParams<{ drawId?: string }>();
  const fetched = useVerify(drawId);
  const machine = useMachine();

  const [serverSeed, setServerSeed] = useState('');
  const [clientSeed, setClientSeed] = useState('');
  const [commitment, setCommitment] = useState('');
  const [id, setId] = useState(drawId ?? '');

  // Pre-fill from the fetched draw, but everything stays editable — a visitor
  // should be able to paste values we never gave them.
  useEffect(() => {
    const d = fetched.data?.inputs;
    if (!d) return;
    setServerSeed(d.serverSeed);
    setClientSeed(d.clientSeed);
    setCommitment(d.priorCommitment);
    setId(String(d.drawId));
  }, [fetched.data]);

  const odds = machine.data?.oddsPpm ?? [0, 978_392, 19_608, 2_000, 0];

  const computed = useMemo(() => {
    const ss = hexToBytes(serverSeed);
    const cs = hexToBytes(clientSeed);
    const com = hexToBytes(commitment);
    if (!ss || !cs || !com || !id) return null;

    const seal = keccak_256(ss);
    const sealValid = bytesToHex(seal) === bytesToHex(com);

    const idBe = new Uint8Array(8);
    new DataView(idBe.buffer).setBigUint64(0, BigInt(id), false);
    const input = new Uint8Array(72);
    input.set(ss, 0);
    input.set(cs, 32);
    input.set(idBe, 64);
    const entropy = keccak_256(input);

    const roll = new DataView(entropy.buffer, entropy.byteOffset, 4).getUint32(0, false) % 1_000_000;
    let acc = 0;
    let tier: number | null = null;
    for (let t = 0; t < odds.length; t++) {
      acc += odds[t];
      if (roll < acc) {
        tier = t;
        break;
      }
    }

    return { seal: bytesToHex(seal), sealValid, entropy: bytesToHex(entropy), roll, tier };
  }, [serverSeed, clientSeed, commitment, id, odds]);

  const recorded = fetched.data?.result?.tier ?? null;
  const names = ['', 'COMMON', 'RARITY', 'CROWN', ''];

  return (
    <div className="wrap narrow" style={{ paddingTop: 'var(--s-6)' }}>
      <h1 className="display" style={{ fontSize: 'var(--t-44)' }}>
        Verify a draw
      </h1>

      <p className="light dim" style={{ marginTop: 'var(--s-3)' }}>
        How this works, in full.
      </p>

      <p>
        Before a single box was sold, we generated 32 random bytes and hashed them a hundred
        thousand times, each hash feeding the next. We published the <em>last</em> value of that
        chain on-chain, in a transaction memo — a commitment to a sequence nobody had seen. Seeds are then revealed in
        reverse: each one we reveal hashes to the value we published before it. You can chain that
        check backwards as far as the history goes.
      </p>
      <p>
        Your own result comes from hashing the revealed seed together with the seed your browser
        generated and the draw's number. We committed before knowing your seed; you contributed
        after our commitment was already public. Neither side controls the outcome, and we cannot
        substitute a different seed after seeing yours, because only the true preimage hashes to the
        committed value.
      </p>

      <hr className="rule rule-brass" />

      <div className="stack">
        {(
          [
            ['Server seed', serverSeed, setServerSeed],
            ['Client seed', clientSeed, setClientSeed],
            ['Prior commitment', commitment, setCommitment],
          ] as const
        ).map(([label, value, set]) => (
          <div key={label}>
            <label>{label}</label>
            <input value={value} onChange={(e) => set(e.target.value)} placeholder="0x…" spellCheck={false} />
          </div>
        ))}
        <div>
          <label>Draw id</label>
          <input value={id} onChange={(e) => setId(e.target.value.replace(/\D/g, ''))} />
        </div>
      </div>

      {computed && (
        <div className="stack" style={{ marginTop: 'var(--s-5)' }}>
          {/* 1. The seal */}
          <div className={computed.sealValid ? 'panel' : 'panel panel-alarm'}>
            <h3 className="eyebrow">1 · The seal</h3>
            <p className="risk" style={{ margin: 0 }}>
              keccak256(server seed)
            </p>
            <p className="seal">{computed.seal}</p>
            <div
              style={{
                borderTop: `1px solid ${computed.sealValid ? 'var(--brass-lit)' : 'var(--lot)'}`,
                margin: 'var(--s-2) 0',
              }}
            />
            <p className="risk" style={{ margin: 0 }}>
              Commitment published before the draw
            </p>
            <p className="seal">{commitment.trim()}</p>
            <p
              className="mono"
              style={{
                fontSize: 'var(--t-12)',
                color: computed.sealValid ? 'var(--brass-lit)' : 'var(--lot)',
              }}
            >
              {computed.sealValid
                ? 'MATCH — the revealed seed is the one that was committed to.'
                : 'NO MATCH — these values do not belong to the same draw.'}
            </p>
          </div>

          {/* 2 and 3. The roll on the ladder */}
          <div className="panel">
            <h3 className="eyebrow">2 · The result</h3>
            <p className="seal">{computed.entropy}</p>
            <p className="mono" style={{ fontSize: 'var(--t-14)' }}>
              first 4 bytes mod 1,000,000 = <span className="brass">{computed.roll.toLocaleString()}</span>
            </p>

            {/* The ladder, drawn with hairlines, with a marker at the roll. */}
            <div style={{ marginTop: 'var(--s-4)' }}>
              <div style={{ display: 'flex', height: 28, border: '1px solid var(--rule-brass)' }}>
                {odds.map((ppm, t) =>
                  ppm > 0 ? (
                    <div
                      key={t}
                      title={`${names[t]} — ${(ppm / 10_000).toFixed(4)}%`}
                      style={{
                        flex: ppm,
                        borderRight: t < odds.length - 1 ? '1px solid var(--rule-brass)' : undefined,
                        background:
                          t === computed.tier
                            ? 'color-mix(in srgb, var(--brass) 28%, transparent)'
                            : 'transparent',
                        fontSize: 10,
                        display: 'grid',
                        placeItems: 'center',
                        overflow: 'hidden',
                        whiteSpace: 'nowrap',
                      }}
                      className="mono dim"
                    >
                      {ppm / 10_000 > 2 ? names[t] : ''}
                    </div>
                  ) : null,
                )}
              </div>
              <div
                style={{
                  position: 'relative',
                  height: 14,
                  marginTop: 2,
                }}
              >
                <span
                  className="mono"
                  style={{
                    position: 'absolute',
                    left: `${Math.min((computed.roll / 1_000_000) * 100, 98)}%`,
                    fontSize: 10,
                    color: 'var(--brass-lit)',
                    transform: 'translateX(-50%)',
                  }}
                >
                  ▲
                </span>
              </div>
            </div>

            <p className="mono" style={{ fontSize: 'var(--t-14)', marginTop: 'var(--s-3)' }}>
              Class:{' '}
              <span className="brass">
                {computed.tier !== null ? names[computed.tier] : 'unresolved'}
              </span>
              {recorded !== null && (
                <>
                  {' · recorded on-chain: '}
                  <span className={recorded === computed.tier ? 'brass' : 'lot'}>
                    {names[recorded]}
                    {recorded === computed.tier ? ' (match)' : ' (mismatch)'}
                  </span>
                </>
              )}
            </p>
          </div>
        </div>
      )}

      {!computed && (
        <p className="empty">
          Paste all four values to verify. Each seed and the commitment are 32 bytes of hex. If you
          came here from a draw page they are filled in already.
        </p>
      )}

      <hr className="rule" />

      <h2 className="subhead">Run it yourself</h2>
      <p className="risk">
        Copy this and run it anywhere. It needs one dependency and none of our infrastructure.
      </p>
      <pre
        className="mono"
        style={{
          background: 'var(--ink-raised)',
          border: '1px solid var(--rule)',
          borderRadius: 'var(--radius)',
          padding: 'var(--s-3)',
          fontSize: 'var(--t-12)',
          overflowX: 'auto',
          lineHeight: 1.6,
        }}
      >
        {SNIPPET}
      </pre>
      <button className="quiet" onClick={() => navigator.clipboard?.writeText(SNIPPET)}>
        Copy
      </button>
    </div>
  );
}

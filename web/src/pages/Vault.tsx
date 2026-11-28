import { useWallet } from '@solana/wallet-adapter-react';
import { useWalletModal } from '@solana/wallet-adapter-react-ui';
import { Link } from 'react-router-dom';

import { useVault } from '../lib/api';

export default function Vault() {
  const { publicKey } = useWallet();
  const { setVisible } = useWalletModal();
  const vault = useVault(publicKey?.toBase58());

  if (!publicKey) {
    return (
      <div className="wrap narrow" style={{ padding: 'var(--s-7) var(--gutter)' }}>
        <h1 className="display" style={{ fontSize: 'var(--t-44)' }}>
          Your vault
        </h1>
        <p className="light dim">Connect the wallet that holds your certificates.</p>
        <button className="primary" onClick={() => setVisible(true)} style={{ marginTop: 'var(--s-3)' }}>
          Connect a wallet
        </button>
      </div>
    );
  }

  const v = vault.data;

  return (
    <div className="wrap" style={{ paddingTop: 'var(--s-6)' }}>
      <div className="between">
        <h1 className="display" style={{ fontSize: 'var(--t-44)' }}>
          Your vault
        </h1>
        {v && v.count > 0 && (
          <div className="row" style={{ gap: 'var(--s-5)' }}>
            <div>
              <div className="mono" style={{ fontSize: 'var(--t-28)' }}>
                ${v.markTotal}
              </div>
              <div className="eyebrow">At mark</div>
            </div>
            <div style={{ borderLeft: '1px solid var(--rule-brass)', paddingLeft: 'var(--s-5)' }}>
              <div className="mono brass" style={{ fontSize: 'var(--t-28)' }}>
                ${v.deskTotal}
              </div>
              <div className="eyebrow">Desk would pay</div>
            </div>
          </div>
        )}
      </div>

      <hr className="rule rule-brass" />

      {vault.isLoading && <p className="empty mono">Reading your certificates…</p>}

      {v && v.count === 0 && (
        <div className="empty">
          <p className="light">Nothing here yet.</p>
          <p>
            Open a box at the <Link to="/cabinet">cabinet</Link> and whatever you pull lands here.
          </p>
        </div>
      )}

      {v && v.count > 0 && (
        <table>
          <thead>
            <tr>
              <th>Work</th>
              <th>Class</th>
              <th className="num">Serial</th>
              <th className="num">Mark</th>
              <th className="num">Desk bid</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {v.certificates.map((c) => (
              <tr key={c.certId} className={c.tierName === 'CROWN' ? 'tier-crown' : ''}>
                <td>
                  <Link to={`/c/${c.certId}`} className="bare">
                    <span className="title-italic subhead" style={{ fontSize: 'var(--t-16)' }}>
                      {c.title}
                    </span>
                  </Link>
                  <br />
                  <span className="mono dim" style={{ fontSize: 'var(--t-12)' }}>
                    {c.workId} · cert {c.certId}
                  </span>
                </td>
                <td>
                  <span className={c.tierName === 'CROWN' ? 'chip chip-crown' : 'chip'}>
                    {c.grade ?? c.tierName}
                  </span>
                </td>
                <td className="num">
                  {c.serial}/{c.editionCap}
                </td>
                <td className="num">${c.mark}</td>
                <td className="num brass">${c.deskBid}</td>
                <td style={{ fontSize: 'var(--t-12)' }}>
                  {c.redeemed ? (
                    <span className="lot">Claimed — locked to its card</span>
                  ) : (
                    <Link to={`/c/${c.certId}`} className="bare dim">
                      Sell or claim →
                    </Link>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

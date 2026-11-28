import { useFunds } from '../lib/api';

const EXPLORER = 'https://solscan.io/account/';

function Account({ label, address, note }: { label: string; address: string | null; note: string }) {
  return (
    <div style={{ borderTop: '1px solid var(--rule)', padding: 'var(--s-3) 0' }}>
      <div className="between">
        <span className="eyebrow">{label}</span>
        {address ? (
          <a className="mono" href={`${EXPLORER}${address}`} target="_blank" rel="noreferrer" style={{ fontSize: 'var(--t-12)' }}>
            {address.slice(0, 8)}…{address.slice(-8)}
          </a>
        ) : (
          <span className="mono dim" style={{ fontSize: 'var(--t-12)' }}>
            not published
          </span>
        )}
      </div>
      <p className="risk" style={{ margin: 'var(--s-1) 0 0' }}>
        {note}
      </p>
    </div>
  );
}

export default function Funds() {
  const funds = useFunds();
  const f = funds.data;

  return (
    <div className="wrap narrow" style={{ paddingTop: 'var(--s-6)' }}>
      <h1 className="display" style={{ fontSize: 'var(--t-44)' }}>
        Funds
      </h1>
      <p className="light dim">
        Addresses, not assurances. Every one of these is public and you can read its balance
        without asking us.
      </p>

      {f && (
        <>
          <div style={{ marginTop: 'var(--s-5)' }}>
            <div className="counter brass">${f.paidOutByDesk}</div>
            <div className="eyebrow" style={{ marginTop: 'var(--s-2)' }}>
              Paid out by the desk to date
            </div>
          </div>

          <div style={{ marginTop: 'var(--s-5)' }}>
            <Account
              label="Desk float"
              address={f.deskFloat}
              note="The standing bid is paid from here. If this is empty, the desk cannot buy — check it before you rely on the bid."
            />
            <Account
              label="Escrow"
              address={f.escrow}
              note="Where your payment sits between opening a box and the draw settling. It does not reach us until the draw resolves, which is what makes the refund path honest."
            />
            <Account
              label="Treasury"
              address={f.treasury}
              note="Settled box revenue. Operations come from here."
            />
            <Account
              label="Reserve"
              address={f.reserve}
              note="The acquisition fund. It does one thing: it buys art."
            />
          </div>

          <p className="risk" style={{ marginTop: 'var(--s-5)' }}>
            {f.note}
          </p>

          <hr className="rule" />

          <h2 className="subhead">Acquisitions</h2>
          <p style={{ fontSize: 'var(--t-14)', maxWidth: 620 }}>
            At the budgets the funds operate on, the famous names arrive as prints, editions and
            works on paper rather than unique canvases. That is the right place to start rather
            than a compromise: editions have transparent auction histories and divide into
            fractions honestly.
          </p>
          <p style={{ fontSize: 'var(--t-14)', maxWidth: 620 }}>
            Buyer's premium runs 25–30%, so a $40,000 fund bids to roughly $30,000. We publish every
            attempt, including the ones we lose. A ledger with losses in it is worth more than a
            spotless record nobody watched being made.
          </p>
        </>
      )}

      {funds.isLoading && <p className="empty mono">Reading the accounts…</p>}
    </div>
  );
}

export default function Terms() {
  return (
    <div className="wrap narrow" style={{ paddingTop: 'var(--s-6)' }}>
      <h1 className="display" style={{ fontSize: 'var(--t-44)' }}>
        Terms
      </h1>
      <p className="risk">
        Plain-language summary. The full terms are in the repository alongside the program source,
        and the program itself is the authority on anything mechanical.
      </p>

      <h2 className="subhead" style={{ marginTop: 'var(--s-5)' }}>
        What you get
      </h2>
      <p>
        A certificate recording one share of one named artwork at a stated mark. It is a receipt
        against a work the studio holds. It is not a security, not a share of revenue, not equity,
        and not a claim on any asset other than the fragment it names.
      </p>

      <h2 className="subhead" style={{ marginTop: 'var(--s-5)' }}>
        Randomness
      </h2>
      <p>
        Boxes are randomised. The odds are published on-chain and the expected value is published
        on the cabinet. Most boxes return less than the price paid. Nothing about a past draw
        changes the odds of a future one.
      </p>

      <h2 className="subhead" style={{ marginTop: 'var(--s-5)' }}>
        The desk bid
      </h2>
      <p>
        The desk buys unclaimed certificates at 80% of the published mark, paid immediately in
        USDC. The bid is funded from a public account and you can check its balance before relying
        on it. Marks are our published valuations and can change; they expire, and an expired
        valuation cannot be committed to the machine.
      </p>

      <h2 className="subhead" style={{ marginTop: 'var(--s-5)' }}>
        Refunds
      </h2>
      <p>
        If a draw is not settled within ten minutes of payment, the payment is returned to the
        wallet that sent it. We do not offer refunds on settled draws — the outcome is the
        product. A payment that is not exactly the box price, or that carries no valid memo, does
        not open a box; contact us and it will be returned.
      </p>

      <h2 className="subhead" style={{ marginTop: 'var(--s-5)' }}>
        Physical claims
      </h2>
      <p>
        Claiming the card locks the certificate permanently and irreversibly. Shipping is
        worldwide and included; import duty is yours. We cannot reverse a claim, and a claimed
        certificate cannot be sold back to the desk.
      </p>

      <h2 className="subhead" style={{ marginTop: 'var(--s-5)' }}>
        Risks we will state plainly
      </h2>
      <ul style={{ fontSize: 'var(--t-14)', lineHeight: 1.7 }}>
        <li>Artworks are held by the studio. A certificate is a receipt against that custody, not trustless escrow.</li>
        <li>Certificates and ownership are recorded in our ledger, not in a smart contract. Payments are on-chain; the record of what you hold is ours.</li>
        <li>Marks are our valuations. They are not auction results and not guarantees.</li>
        <li>The desk bid depends on the float being funded. The float is public so you can verify it.</li>
        <li>Software can fail. The automatic refund exists because we assume it will.</li>
        <li>This is not an investment. Treat money spent here as spent.</li>
      </ul>

      <h2 className="subhead" style={{ marginTop: 'var(--s-5)' }}>
        Eligibility
      </h2>
      <p>
        You must be of legal age where you live. Opening boxes may be unavailable in some regions;
        where it is, the interface will say so rather than fail quietly.
      </p>

      <p className="risk" style={{ marginTop: 'var(--s-6)' }}>
        If something here is unclear, that is a fault in the writing rather than an intentional
        gap. Ask and we will fix the wording.
      </p>
    </div>
  );
}

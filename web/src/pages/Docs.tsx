import { Link } from 'react-router-dom';

export default function Docs() {
  return (
    <div className="wrap narrow" style={{ paddingTop: 'var(--s-6)' }}>
      <h1 className="display" style={{ fontSize: 'var(--t-44)' }}>
        How it works
      </h1>

      <h2 className="subhead" style={{ marginTop: 'var(--s-5)' }}>
        What you are buying
      </h2>
      <p>
        A box costs $25 in USDC. Inside is a certificate for one share of one artwork, drawn from
        a published ladder. The certificate records which work, which number in the edition, and
        the work's mark — our published valuation. The desk will buy that certificate back at 80%
        of mark at any time, so the fragment has an exit rather than being a share in an
        abstraction.
      </p>
      <p>
        The expected value of a box is{' '}
        <strong className="mono">$18.50 on a $25 box — 74%</strong>. We publish that number because
        it is the most important one, and most boxes return less than you paid. The 26% is what
        funds the studio, the desk float and the acquisitions.
      </p>

      <h2 className="subhead" style={{ marginTop: 'var(--s-5)' }}>
        The ladder
      </h2>
      <table>
        <thead>
          <tr>
            <th>Class</th>
            <th className="num">Edition</th>
            <th className="num">Mark</th>
            <th className="num">Desk pays</th>
            <th className="num">Odds</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>COMMON</td>
            <td className="num">300</td>
            <td className="num">$17.50</td>
            <td className="num">$14.00</td>
            <td className="num">97.84%</td>
          </tr>
          <tr className="tier-rarity">
            <td>RARITY</td>
            <td className="num">25</td>
            <td className="num">$52.50</td>
            <td className="num">$42.00</td>
            <td className="num">1 in 51</td>
          </tr>
          <tr className="tier-crown">
            <td>CROWN</td>
            <td className="num">5</td>
            <td className="num">$175.00</td>
            <td className="num">$140.00</td>
            <td className="num">1 in 500</td>
          </tr>
        </tbody>
      </table>

      <h2 className="subhead" style={{ marginTop: 'var(--s-5)' }}>
        Why the draw is fair
      </h2>
      <p>
        Solana has no trustworthy source of randomness a program can reach for, and using block
        data would be theatre. So we use a construction that does not depend on chain entropy at
        all.
      </p>
      <p>
        Before any box was sold we generated 32 random bytes and hashed them a hundred thousand
        times, each hash feeding the next, then published the last value on-chain. Seeds are
        revealed in reverse: every one we reveal hashes to the value published before it, and the
        program refuses any seed that does not. Your browser contributes a seed of its own, which
        we cannot know in advance. Neither side controls the result.
      </p>
      <p>
        <Link to="/verify" className="brass">
          The verifier page
        </Link>{' '}
        runs the whole computation in your browser and includes the function as a copyable snippet,
        so you can check a draw without our server or this website.
      </p>

      <h2 className="subhead" style={{ marginTop: 'var(--s-5)' }}>
        If we fail
      </h2>
      <p>
        Opening a box and settling it are two transactions, by necessity — a single transaction
        would require the seed to be known at open time, which destroys the guarantee. Your payment
        sits in escrow in between.
      </p>
      <p>
        Ten minutes after opening, you can reclaim it yourself by calling{' '}
        <span className="mono">refund_unsettled</span>. That path is signed by you and only you. It
        does not need us to be awake, solvent, or willing. It is the single most important line in
        the program, and everything else about trusting us follows from it existing.
      </p>

      <h2 className="subhead" style={{ marginTop: 'var(--s-5)' }}>
        The physical card
      </h2>
      <p>
        Any unclaimed certificate can be turned into an object: a printed card in a case, with an
        NFC chip and a signed certificate of authenticity. The $25 covers the card, the case, the
        chip, the COA and worldwide postage; import duty is excluded. Print on demand, next-day
        dispatch.
      </p>
      <p>
        Claiming locks the certificate permanently. It can never be sold to the desk or transferred
        again. Provenance only means something if it cannot fork into one person holding the record
        and another holding the card.
      </p>

      <h2 className="subhead" style={{ marginTop: 'var(--s-5)' }}>
        What this is not
      </h2>
      <p>
        Artefracts is a studio, not a fund. A certificate is not a security, a share of revenue, or
        a claim on anything but the specific fragment it names. We do not publish revenue as a
        headline number because it invites being read as a yield.
      </p>
      <p className="risk">
        Boxes are randomised. Outcomes vary. Most draws return less than the ticket price. Only
        spend what you can afford to lose. See <Link to="/terms">the terms</Link>.
      </p>
    </div>
  );
}

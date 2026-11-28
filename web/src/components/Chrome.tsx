import { WalletMultiButton } from '@solana/wallet-adapter-react-ui';
import { Link, NavLink, useLocation } from 'react-router-dom';

const LINKS = [
  { to: '/cabinet', label: 'Cabinet' },
  { to: '/gallery', label: 'Collection' },
  { to: '/floor', label: 'Floor' },
  { to: '/vault', label: 'Vault' },
  { to: '/transparency', label: 'Transparency' },
  { to: '/docs', label: 'Docs' },
];

export function Nav() {
  const { pathname } = useLocation();
  // The reveal is a held moment; chrome around it breaks the spell.
  if (pathname.startsWith('/pull/')) return null;

  return (
    <header
      style={{
        borderBottom: '1px solid var(--rule)',
        position: 'sticky',
        top: 0,
        zIndex: 20,
        background: 'color-mix(in srgb, var(--ink) 92%, transparent)',
        backdropFilter: 'blur(8px)',
      }}
    >
      <div
        className="wrap"
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 'var(--s-4)',
          minHeight: 64,
        }}
      >
        <Link to="/" className="bare display" style={{ fontSize: 'var(--t-28)' }}>
          Artefracts
        </Link>

        <nav
          style={{
            display: 'flex',
            gap: 'var(--s-4)',
            flexWrap: 'wrap',
            fontSize: 'var(--t-14)',
          }}
        >
          {LINKS.map((l) => (
            <NavLink
              key={l.to}
              to={l.to}
              className="bare"
              style={({ isActive }) => ({
                borderBottom: isActive ? '1px solid var(--brass-lit)' : '1px solid transparent',
                color: isActive ? 'var(--brass-lit)' : 'var(--cream)',
                paddingBottom: 2,
              })}
            >
              {l.label}
            </NavLink>
          ))}
        </nav>

        <WalletMultiButton
          style={{
            background: 'transparent',
            border: '1px solid var(--brass)',
            borderRadius: 'var(--radius)',
            color: 'var(--cream)',
            fontFamily: 'var(--data)',
            fontSize: 'var(--t-12)',
            height: 38,
            lineHeight: '38px',
            padding: '0 16px',
          }}
        />
      </div>
    </header>
  );
}

export function Footer() {
  const { pathname } = useLocation();
  if (pathname.startsWith('/pull/')) return null;

  return (
    <footer style={{ borderTop: '1px solid var(--rule-brass)', marginTop: 'var(--s-7)' }}>
      <div className="wrap" style={{ padding: 'var(--s-5) var(--gutter)' }}>
        <div className="between">
          <div className="row" style={{ fontSize: 'var(--t-14)' }}>
            <Link to="/gallery" className="bare dim">
              Collection
            </Link>
            <Link to="/cabinet" className="bare dim">
              Cabinet
            </Link>
            <Link to="/funds" className="bare dim">
              Funds
            </Link>
            <Link to="/verify" className="bare dim">
              Verify
            </Link>
            <Link to="/docs" className="bare dim">
              Docs
            </Link>
            <Link to="/terms" className="bare dim">
              Terms
            </Link>
          </div>
          <span className="mono dim" style={{ fontSize: 'var(--t-12)' }}>
            Solana · USDC
          </span>
        </div>

        <p className="risk" style={{ marginTop: 'var(--s-4)', maxWidth: 620 }}>
          Boxes are randomised. Outcomes vary, and most draws return less than the ticket price —
          the expected value is published on the cabinet. Only spend what you can afford to lose.
        </p>
      </div>
    </footer>
  );
}

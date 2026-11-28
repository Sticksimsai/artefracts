/**
 * The fulfilment queue.
 *
 * The admin token is typed in here and held in component state for the
 * session. It is never read from an environment variable: a `VITE_`-prefixed
 * secret is inlined into the production bundle and served to every visitor.
 * That is not a theoretical concern — it is how admin tokens leak.
 */

import { useState } from 'react';

interface Order {
  orderNo: number;
  certId: number;
  status: string;
  name: string;
  line1: string;
  line2: string | null;
  city: string;
  region: string | null;
  postcode: string;
  country: string;
  email: string | null;
  chipUid: string | null;
  trackingRef: string | null;
  workId: string;
  title: string;
  grade: string | null;
  serial: number;
  editionCap: number;
  mark: string;
  pack: { card: string; coa: string; chipPayload: string };
}

const BASE = (import.meta.env.VITE_API_URL ?? 'http://localhost:3000').replace(/\/$/, '');

const STATUSES = ['ordered', 'printing', 'dispatched', 'delivered', 'cancelled'] as const;

export default function AdminRedemptions() {
  const [token, setToken] = useState('');
  const [orders, setOrders] = useState<Order[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function load() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`${BASE}/admin/redemptions`, {
        headers: { 'x-admin-token': token },
      });
      if (!res.ok) throw new Error(res.status === 401 ? 'Wrong token.' : `${res.status} ${res.statusText}`);
      setOrders((await res.json()) as Order[]);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load the queue.');
      setOrders(null);
    } finally {
      setBusy(false);
    }
  }

  async function setStatus(orderNo: number, status: string) {
    setBusy(true);
    try {
      const res = await fetch(`${BASE}/admin/redemptions/${orderNo}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-admin-token': token },
        body: JSON.stringify({ status }),
      });
      if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not update the order.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="wrap" style={{ paddingTop: 'var(--s-6)' }}>
      <h1 className="display" style={{ fontSize: 'var(--t-44)' }}>
        Fulfilment
      </h1>

      <div className="panel" style={{ maxWidth: 480, marginTop: 'var(--s-4)' }}>
        <label htmlFor="token">Admin token</label>
        <input
          id="token"
          type="password"
          value={token}
          autoComplete="off"
          onChange={(e) => setToken(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && load()}
        />
        <button onClick={load} disabled={busy || token.length < 24} style={{ marginTop: 'var(--s-3)' }}>
          {busy ? 'Working…' : 'Load queue'}
        </button>
        {error && (
          <p style={{ color: 'var(--lot)', fontSize: 'var(--t-14)', marginBottom: 0 }}>{error}</p>
        )}
        <p className="risk" style={{ marginBottom: 0 }}>
          Held in memory for this tab only. Never stored and never bundled.
        </p>
      </div>

      {orders && orders.length === 0 && (
        <div className="empty">
          <p className="light">No orders in the queue.</p>
          <p>Claims appear here the moment a certificate is locked on-chain.</p>
        </div>
      )}

      {orders && orders.length > 0 && (
        <div style={{ marginTop: 'var(--s-5)', overflowX: 'auto' }}>
          <table>
            <thead>
              <tr>
                <th className="num">Nº</th>
                <th>Work</th>
                <th>Pack</th>
                <th>Ship to</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {orders.map((o) => (
                <tr key={o.orderNo}>
                  <td className="num">{o.orderNo}</td>
                  <td>
                    <span className="subhead title-italic" style={{ fontSize: 'var(--t-16)' }}>
                      {o.title}
                    </span>
                    <br />
                    <span className="mono dim" style={{ fontSize: 'var(--t-12)' }}>
                      {o.workId} · {o.serial}/{o.editionCap} · cert {o.certId} · ${o.mark}
                    </span>
                  </td>
                  <td className="mono" style={{ fontSize: 'var(--t-12)' }}>
                    {o.pack.card}
                    <br />
                    {o.pack.coa}
                    <br />
                    <span className="dim">{o.pack.chipPayload}</span>
                  </td>
                  <td style={{ fontSize: 'var(--t-12)', minWidth: 180 }}>
                    {o.name}
                    <br />
                    {o.line1}
                    {o.line2 && (
                      <>
                        <br />
                        {o.line2}
                      </>
                    )}
                    <br />
                    {o.city}
                    {o.region ? `, ${o.region}` : ''} {o.postcode}
                    <br />
                    <span className="mono">{o.country}</span>
                  </td>
                  <td>
                    <select
                      value={o.status}
                      onChange={(e) => setStatus(o.orderNo, e.target.value)}
                      disabled={busy}
                      style={{ minWidth: 130 }}
                    >
                      {STATUSES.map((s) => (
                        <option key={s} value={s}>
                          {s}
                        </option>
                      ))}
                    </select>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

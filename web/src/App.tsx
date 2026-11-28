import { lazy, Suspense } from 'react';
import { Route, Routes } from 'react-router-dom';

import { Footer, Nav } from './components/Chrome';

// The cabinet and the reveal pull in the wallet adapters; everything else
// should not wait on them.
const Landing = lazy(() => import('./pages/Landing'));
const Cabinet = lazy(() => import('./pages/Cabinet'));
const Pull = lazy(() => import('./pages/Pull'));
const Vault = lazy(() => import('./pages/Vault'));
const Certificate = lazy(() => import('./pages/Certificate'));
const Work = lazy(() => import('./pages/Work'));
const Tap = lazy(() => import('./pages/Tap'));
const Floor = lazy(() => import('./pages/Floor'));
const Gallery = lazy(() => import('./pages/Gallery'));
const Funds = lazy(() => import('./pages/Funds'));
const Transparency = lazy(() => import('./pages/Transparency'));
const Verify = lazy(() => import('./pages/Verify'));
const Docs = lazy(() => import('./pages/Docs'));
const Terms = lazy(() => import('./pages/Terms'));
const AdminRedemptions = lazy(() => import('./pages/AdminRedemptions'));

function Loading() {
  return (
    <div className="wrap empty mono" style={{ fontSize: 'var(--t-12)' }}>
      Loading…
    </div>
  );
}

function NotFound() {
  return (
    <div className="wrap narrow" style={{ padding: 'var(--s-7) var(--gutter)' }}>
      <h1 className="display" style={{ fontSize: 'var(--t-44)' }}>
        Nothing hangs here
      </h1>
      <p className="light dim">
        That page does not exist. The collection is at <a href="/gallery">/gallery</a> and the
        cabinet at <a href="/cabinet">/cabinet</a>.
      </p>
    </div>
  );
}

export default function App() {
  return (
    <>
      <Nav />
      <main>
        <Suspense fallback={<Loading />}>
          <Routes>
            <Route path="/" element={<Landing />} />
            <Route path="/cabinet" element={<Cabinet />} />
            <Route path="/pull/:drawId" element={<Pull />} />
            <Route path="/vault" element={<Vault />} />
            <Route path="/c/:certId" element={<Certificate />} />
            <Route path="/w/:workId" element={<Work />} />
            <Route path="/t/:workId/:serial" element={<Tap />} />
            <Route path="/floor" element={<Floor />} />
            <Route path="/gallery" element={<Gallery />} />
            <Route path="/funds" element={<Funds />} />
            <Route path="/transparency" element={<Transparency />} />
            <Route path="/verify" element={<Verify />} />
            <Route path="/verify/:drawId" element={<Verify />} />
            <Route path="/docs" element={<Docs />} />
            <Route path="/terms" element={<Terms />} />
            <Route path="/admin/redemptions" element={<AdminRedemptions />} />
            <Route path="*" element={<NotFound />} />
          </Routes>
        </Suspense>
      </main>
      <Footer />
    </>
  );
}

import { Component, lazy, Suspense, useMemo, type ReactNode } from 'react';
import { Link, NavLink, Route, Routes } from 'react-router';
import { UiProvider, type UiContextValue } from '@mish/ui';
import { remotes, type RemoteName } from './remotes';
import styles from './shell.module.css';

const texts: Record<string, string> = {
  'shell.loading': 'Načítám část aplikace…',
  'shell.remoteError': 'Tuto část aplikace se nepodařilo načíst. Zbytek aplikace funguje dál.',
  'viewer.loading': 'Načítám model…',
  'viewer.error': 'Model se nepodařilo načíst.',
};

/** MF-06: a failing remote does not take the shell down. */
class RemoteBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(error: unknown) {
    console.error('[shell] remote failed', error);
  }
  render() {
    return this.state.failed ? <p role="alert">{texts['shell.remoteError']}</p> : this.props.children;
  }
}

const lazyRemotes = Object.fromEntries(
  Object.entries(remotes).map(([name, r]) => [name, lazy(r.load)]),
) as Record<RemoteName, ReturnType<typeof lazy>>;

function RemoteRoute({ name }: { name: RemoteName }) {
  const Remote = lazyRemotes[name];
  return (
    <div className={styles.remoteSlot}>
      {/* key: without it React reuses the boundary between routes and a failed remote "sticks" to the next one */}
      <RemoteBoundary key={name}>
        <Suspense fallback={<p role="status">{texts['shell.loading']}</p>}>
          <Remote basePath={remotes[name].basePath} />
        </Suspense>
      </RemoteBoundary>
    </div>
  );
}

function Home() {
  return (
    <>
      <h1>Prototyp shellu a dvou remotů</h1>
      <p>
        Shell (host) načítá remoty <Link to="/models">Modely</Link> a <Link to="/chapters">Kapitoly</Link> přes Module
        Federation. Oba remoty kreslí 3D model přes sdílený balíček <code>@mish/3d-viewer</code>.
      </p>
      <p>Data jsou mock (statické JSON), backend není součástí prototypu.</p>
    </>
  );
}

export function App() {
  const ui = useMemo<UiContextValue>(() => ({ locale: 'cs', t: (k) => texts[k] ?? k }), []);
  return (
    <UiProvider value={ui}>
      <a className={styles.skip} href="#main">
        Přeskočit na obsah
      </a>
      <header className={styles.header}>
        <div className={styles.headerInner}>
          <Link className={styles.brand} to="/">
            MISH
          </Link>
          <nav className={styles.nav} aria-label="Hlavní navigace">
            <ul>
              <li>
                <NavLink to="/models">Modely</NavLink>
              </li>
              <li>
                <NavLink to="/chapters">Kapitoly</NavLink>
              </li>
            </ul>
          </nav>
        </div>
      </header>
      <main id="main" className={styles.main} tabIndex={-1}>
        <Routes>
          <Route index element={<Home />} />
          <Route path="models/*" element={<RemoteRoute name="models" />} />
          <Route path="chapters/*" element={<RemoteRoute name="chapters" />} />
          <Route path="*" element={<h1>Stránka nenalezena</h1>} />
        </Routes>
      </main>
    </UiProvider>
  );
}

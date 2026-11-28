// MF-03: typed contract of each remote's `./App` expose. Checked by the compiler on the shell side;
// #18 (W8) moves the type next to the remote so both sides share it.
declare module 'models/App' {
  const App: import('react').ComponentType<import('./remotes').RemoteAppProps>;
  export default App;
}

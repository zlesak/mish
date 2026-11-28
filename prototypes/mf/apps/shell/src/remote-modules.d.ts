// MF-03: typed contract of what each remote exposes. In the real monorepo (#13) this type would come from
// the remote's own package so the compiler checks both sides; here it is declared by hand.
declare module 'models/App' {
  const App: import('react').ComponentType<{ basePath: string }>;
  export default App;
}
declare module 'chapters/App' {
  const App: import('react').ComponentType<{ basePath: string }>;
  export default App;
}

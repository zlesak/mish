// MF-03: each remote's `./App` expose, typed by the one contract in @mish/mf-config/contract (the remote's App
// satisfies the same type, so both sides are checked by the compiler).
declare module 'models/App' {
  const App: import('@mish/mf-config/contract').RemoteModule['default'];
  export default App;
}
declare module 'chapters/App' {
  const App: import('@mish/mf-config/contract').RemoteModule['default'];
  export default App;
}
declare module 'quizzes/App' {
  const App: import('@mish/mf-config/contract').RemoteModule['default'];
  export default App;
}
declare module 'courses/App' {
  const App: import('@mish/mf-config/contract').RemoteModule['default'];
  export default App;
}

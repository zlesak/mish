// The build-time render runs in Node: @mish/auth reads `window.location.origin` and listens on `window` when it is
// configured. Imported first by prerender.tsx, so it runs before any other module of the bundle.
const globals = globalThis as { window?: unknown };
globals.window ??= { location: new URL('https://prerender.invalid/'), addEventListener: () => undefined };
export {};

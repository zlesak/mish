// Remotes exist only through Module Federation at runtime. The build-time render of the landing page (VO-06) never
// mounts one, so rsbuild.prerender.config.ts maps every remote's `./App` here.
export default function NoRemote(): never {
  throw new Error('a remote cannot be rendered at build time');
}

import type { RemoteAppProps } from '../remotes';

export default function RemoteStub({ basePath }: RemoteAppProps) {
  return <p data-remote-stub={basePath} />;
}

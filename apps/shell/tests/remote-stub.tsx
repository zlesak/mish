import type { RemoteAppProps } from '@mish/mf-config/contract';

export default function RemoteStub({ basePath }: RemoteAppProps) {
  return <p data-remote-stub={basePath} />;
}

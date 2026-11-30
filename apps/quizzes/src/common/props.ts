import type { RemoteAppProps } from '@mish/mf-config/contract';

/** What the pages of this remote get from App.tsx: the shell's page template and the base path they sit under. */
export type PageProps = Pick<RemoteAppProps, 'Page' | 'basePath'>;

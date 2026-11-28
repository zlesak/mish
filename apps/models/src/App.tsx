import { messages } from './messages';

/** Props the shell passes to every remote (MF-03); the shell declares the same shape in remote-modules.d.ts. */
export interface ModelsAppProps {
  /** Route prefix the shell mounted the remote under, e.g. "/models". */
  basePath: string;
}

export default function ModelsApp({ basePath }: ModelsAppProps) {
  return (
    <section data-remote="models" data-base-path={basePath}>
      <h1>{messages.title}</h1>
    </section>
  );
}

// Where a question's model stands on a page with a large scene (#613): in the page's box beside the question from 64rem
// (`stage`; `null` = not there yet), narrower in the question itself, under its text. Outside such a page (`undefined`)
// the model stays put.
import { createContext } from 'react';
import type { RemoteAppProps } from '@mish/mf-config/contract';

export const SceneStageContext = createContext<{ stage: HTMLElement | null; wide: boolean } | undefined>(undefined);

/** The shell's wait, which says when it takes long and offers a reload: for the viewer's code on its way. */
export const SceneWaitContext = createContext<RemoteAppProps['Waiting']>(undefined);

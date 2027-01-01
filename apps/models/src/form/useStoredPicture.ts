// The picture the section shows: the one just drawn, or the stored one of the model as it is read.
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { downloadModelPicture, getDownloadModelPictureQueryKey } from '@mish/api-client/models';
import type { ModelPicture } from './useModelPicture';
import { useObjectUrls } from './useObjectUrls';

export function useStoredPicture(picture: ModelPicture, modelId: string | undefined) {
  const stored = useQuery({
    queryKey: getDownloadModelPictureQueryKey(modelId ?? '', picture.storedId ?? ''),
    queryFn: ({ signal }) => downloadModelPicture(modelId!, picture.storedId!, { signal }),
    enabled: !!modelId && !!picture.storedId,
    staleTime: Infinity,
  });
  const blob = picture.ready?.blob ?? (picture.storedId ? stored.data : undefined);
  const urlOf = useObjectUrls(blob ? [blob] : []);
  let src: string | undefined;
  try {
    src = blob ? urlOf(blob) : undefined;
  } catch (error) {
    // An answer that is no picture: said in the section, never an error of the page.
    console.warn('[models] the model picture cannot be shown', (error as Error).name);
  }
  /** The address whose bytes the browser could not show. */
  const [broken, setBroken] = useState<string>();
  const unreadable =
    !picture.ready && !!picture.storedId && (stored.isError || (blob !== undefined && (!src || src === broken)));
  return {
    blob,
    src,
    unreadable,
    setBroken,
    retry() {
      setBroken(undefined);
      void stored.refetch();
    },
  };
}

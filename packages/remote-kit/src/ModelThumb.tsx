// The small picture of a model in the editors (#994): on the control that holds a model and in the pickers.
import { ModelPicture } from './ModelPicture';
import styles from './ModelControl.module.css';

/** A cube, for a model without a picture. */
export const modelSign = (
  <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
    <path d="M21 8 12 3 3 8v8l9 5 9-5V8ZM3 8l9 5 9-5M12 13v8" />
  </svg>
);

export function ModelThumb({ modelId, pictureId }: { modelId: string; pictureId?: string | null | undefined }) {
  return (
    <span className={styles.thumb}>
      {pictureId ? (
        <ModelPicture key={pictureId} modelId={modelId} pictureId={pictureId} fallback={modelSign} />
      ) : (
        modelSign
      )}
    </span>
  );
}

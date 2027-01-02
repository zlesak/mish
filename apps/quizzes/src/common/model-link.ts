/** Link to a model's page, of another remote (apps/shell/src/remotes.ts); as `chapterHref`. */
export const modelHref = (modelId: string): string => `/models/${encodeURIComponent(modelId)}`;

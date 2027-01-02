import type { Collection, Document } from 'mongodb';

/** How many items of one kind of content are published and how many are drafts (#1061). */
export interface ContentCount {
  readonly published: number;
  readonly drafts: number;
}

export async function countByState<T extends Document>(collection: Collection<T>): Promise<ContentCount> {
  const collectionOfStates = collection as unknown as Collection<{ state: string }>;
  const [published, drafts] = await Promise.all([
    collectionOfStates.countDocuments({ state: 'published' }),
    collectionOfStates.countDocuments({ state: 'draft' }),
  ]);
  return { published, drafts };
}

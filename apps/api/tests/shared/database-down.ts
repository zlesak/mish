import { Collection, MongoNetworkError } from 'mongodb';
import { vi } from 'vitest';

/** Inserts into `collection` fail as they do when the database has gone away (#723); the returned spy restores. */
export function loseDatabaseOnInsert(collection: string) {
  const real = Collection.prototype.insertOne;
  return vi.spyOn(Collection.prototype, 'insertOne').mockImplementation(function (this: Collection, ...args) {
    if (this.collectionName === collection) return Promise.reject(new MongoNetworkError('connection reset'));
    return real.apply(this, args);
  });
}

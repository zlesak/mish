import { Injectable } from '@nestjs/common';
import { UsersService } from './users.service';

/** #1061 (analytics, the administrator's summary of use): counts only, never who. A port of its own. */
export abstract class UsersUseSource {
  /**
   * Known users by the month (`YYYY-MM` in `timeZone`) of their last signed-in request, those at or after `from`. Each
   * person is in one month only: the record keeps no history.
   */
  abstract lastRequestMonths(from: Date, timeZone: string): Promise<ReadonlyMap<string, number>>;
}

@Injectable()
export class UsersUseSourceImpl extends UsersUseSource {
  constructor(private readonly users: UsersService) {
    super();
  }

  override async lastRequestMonths(from: Date, timeZone: string): Promise<ReadonlyMap<string, number>> {
    const rows = await this.users.collection
      .aggregate<{ _id: string; n: number }>([
        { $match: { lastSeen: { $gte: from } } },
        {
          $group: {
            _id: { $dateToString: { date: '$lastSeen', format: '%Y-%m', timezone: timeZone } },
            n: { $sum: 1 },
          },
        },
      ])
      .toArray();
    return new Map(rows.map((r) => [r._id, r.n]));
  }
}

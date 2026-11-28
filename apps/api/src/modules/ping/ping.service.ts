import { Injectable } from '@nestjs/common';

@Injectable()
export class PingService {
  ping(): { pong: true } {
    return { pong: true };
  }
}

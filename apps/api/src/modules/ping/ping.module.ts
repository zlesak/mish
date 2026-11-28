import { Module } from '@nestjs/common';
import { PingController } from './ping.controller';
import { PingService } from './ping.service';

// Sample module: shows the module layout (folder + public index.ts) until the first real module (models).
@Module({
  controllers: [PingController],
  providers: [PingService],
  exports: [PingService],
})
export class PingModule {}

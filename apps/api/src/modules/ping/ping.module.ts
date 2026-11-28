import { Module, type DynamicModule } from '@nestjs/common';
import { PingItemLoader, PingItemsController, PingItemStore } from './ping-items';
import { PingController } from './ping.controller';
import { PingService } from './ping.service';

// Sample module: shows the module layout (folder + public index.ts) until the first real module (models).
@Module({
  controllers: [PingController],
  providers: [PingService],
  exports: [PingService],
})
export class PingModule {
  /** Adds the sample items bound to the fixture matrix (tests only; see ping-items.ts). */
  static withSampleItems(): DynamicModule {
    return {
      module: PingModule,
      controllers: [PingItemsController],
      providers: [PingItemStore, PingItemLoader],
      exports: [PingItemStore],
    };
  }
}

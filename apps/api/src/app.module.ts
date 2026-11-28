import { Module } from '@nestjs/common';
import { HealthController } from './health/health.controller';
import { PingModule } from './modules/ping';

@Module({
  imports: [PingModule],
  controllers: [HealthController],
})
export class AppModule {}

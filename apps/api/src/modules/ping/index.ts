// Public API of the `ping` module (AR-03). Other modules and the app root import only from here;
// everything else in this folder is internal and the boundaries lint rejects imports of it.
export { PingModule } from './ping.module';
export { PingService } from './ping.service';

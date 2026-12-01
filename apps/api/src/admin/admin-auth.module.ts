import { Global, Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { AdminAuthGuard, AdminSessionService } from './admin-auth.js';

@Global()
@Module({
  imports: [JwtModule.register({})],
  providers: [AdminSessionService, AdminAuthGuard],
  exports: [AdminSessionService, AdminAuthGuard],
})
export class AdminAuthModule {}

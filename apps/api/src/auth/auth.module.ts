import { Global, Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { AuthController } from './auth.controller.js';
import { AuthService } from './auth.service.js';
import { AccessTokenGuard, PinTokenGuard } from './guards.js';
import { OtpService } from './otp.service.js';
import { TokensService } from './tokens.service.js';

@Global()
@Module({
  imports: [JwtModule.register({})],
  controllers: [AuthController],
  providers: [AuthService, OtpService, TokensService, AccessTokenGuard, PinTokenGuard],
  exports: [TokensService, AccessTokenGuard, PinTokenGuard],
})
export class AuthModule {}

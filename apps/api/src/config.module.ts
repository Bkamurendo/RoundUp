import { type DynamicModule, Global, Module } from '@nestjs/common';
import { type AppConfig, loadConfig } from '@roundup/shared';

export const APP_CONFIG = Symbol('APP_CONFIG');

@Global()
@Module({})
export class ConfigModule {
  /** Provide validated config. Pass an explicit config in tests; otherwise read process.env. */
  static forRoot(config?: AppConfig): DynamicModule {
    return {
      module: ConfigModule,
      providers: [{ provide: APP_CONFIG, useFactory: (): AppConfig => config ?? loadConfig() }],
      exports: [APP_CONFIG],
    };
  }
}

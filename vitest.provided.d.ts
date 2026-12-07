import 'vitest';

// Values handed to integration tests by vitest.int.setup.ts, read with `inject()`.
declare module 'vitest' {
  export interface ProvidedContext {
    databaseUrl: string;
    devDatabaseName: string;
    redisUrl: string;
  }
}

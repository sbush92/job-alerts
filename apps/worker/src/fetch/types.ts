/** What the worker remembers about a page between checks (stored on `watch`). */
export interface Validators {
  etag: string | null;
  lastModified: string | null;
  contentHash: string | null;
}

export type FetchFailure =
  | 'robots-disallowed'
  | 'timeout'
  | 'network'
  | 'http-4xx'
  | 'http-5xx'
  | 'too-many-redirects'
  | 'too-large'
  | 'unsupported-content-type'
  | 'invalid-url';

export type FetchResult =
  | { kind: 'fetched'; body: string; url: string; contentType: string; validators: Validators }
  | { kind: 'not-modified'; validators: Validators }
  | { kind: 'failed'; reason: FetchFailure; message: string; retryAfterSeconds?: number };

export interface FetchPageInput {
  url: string;
  validators: Validators;
}

export type FetchPage = (input: FetchPageInput) => Promise<FetchResult>;

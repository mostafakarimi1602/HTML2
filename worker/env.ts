export interface D1Meta {
  changes?: number;
  last_row_id?: number;
}

export interface D1Result<T = Record<string, unknown>> {
  results: T[];
  success: boolean;
  meta: D1Meta;
}

export interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  first<T = Record<string, unknown>>(colName?: string): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<D1Result<T>>;
  run(): Promise<D1Result>;
}

export interface D1Database {
  prepare(query: string): D1PreparedStatement;
  batch<T = Record<string, unknown>>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]>;
}

export interface StaticAssetFetcher {
  fetch(request: Request): Promise<Response>;
}

export interface Env {
  DB: D1Database;
  ASSETS?: StaticAssetFetcher;
  /** Comma-separated explicit origins allowed for CORS (e.g. "https://app.example.com"). */
  ALLOWED_ORIGINS?: string;
  /** Base URL used when building password reset links sent by an external email provider. */
  APP_BASE_URL?: string;
  /** Optional server-side email provider API key (never exposed to frontend). */
  EMAIL_PROVIDER_API_KEY?: string;
  /** Optional environment label: "production" | "staging" | "development". */
  ENVIRONMENT?: string;
}

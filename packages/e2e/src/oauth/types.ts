export interface OAuthCredentials {
  readonly access: string;
  readonly refresh: string;
  readonly expires: number;
}

export interface OAuthAuthInfo {
  readonly url: string;
  readonly instructions: string;
  readonly userCode?: string;
}

export interface OAuthPrompt {
  readonly message: string;
  readonly placeholder?: string;
}

export interface OAuthLoginCallbacks {
  onAuth(info: OAuthAuthInfo): void;
  onPrompt(prompt: OAuthPrompt): Promise<string>;
  onProgress?(message: string): void;
  readonly signal?: AbortSignal;
}

export type FetchFunction = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export interface OAuthProvider<Credentials extends OAuthCredentials = OAuthCredentials, LoginOptions = unknown> {
  readonly id: string;
  readonly name: string;
  login(callbacks: OAuthLoginCallbacks, options?: LoginOptions): Promise<Credentials>;
  refresh(credentials: Credentials): Promise<Credentials>;
  send?(request: Request, credentials: Credentials, upstream: FetchFunction): Promise<Response>;
  models(fetch: FetchFunction): Promise<SubscriptionModel[]>;
  readonly apiKeyEnv?: string;
}

export interface SubscriptionModel {
  readonly id: string;
  readonly name?: string;
  readonly detail?: string;
}

export interface CredentialStore {
  readonly sharedKey?: string;
  get(providerId: string): Promise<OAuthCredentials | undefined>;
  set(providerId: string, credentials: OAuthCredentials): Promise<void>;
  remove(providerId: string): Promise<void>;
  replace(providerId: string, expected: OAuthCredentials, next: OAuthCredentials): Promise<boolean>;
  list(): Promise<string[]>;
  exclusive<T>(providerId: string, refresh: () => Promise<T>): Promise<T>;
}

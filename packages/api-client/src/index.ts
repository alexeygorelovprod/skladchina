export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
  ) {
    super(code);
  }
}

export type TokenPair = { accessToken: string; refreshToken: string };

export class ApiClient {
  constructor(
    private readonly baseUrl: string,
    private readonly refreshPath: string,
    private accessToken: string | null = null,
    private refreshToken: string | null = null,
  ) {}

  setTokens(tokens: TokenPair | null): void {
    this.accessToken = tokens?.accessToken ?? null;
    this.refreshToken = tokens?.refreshToken ?? null;
  }

  getRefreshToken(): string | null {
    return this.refreshToken;
  }

  getAccessToken(): string | null {
    return this.accessToken;
  }

  async request<T>(method: string, path: string, body?: unknown, isRetry = false): Promise<T> {
    const headers: Record<string, string> = {};
    const init: RequestInit = { method, headers };
    if (body instanceof FormData) {
      init.body = body;
    } else if (body !== undefined) {
      headers["content-type"] = "application/json";
      init.body = JSON.stringify(body);
    }
    if (this.accessToken) headers.authorization = `Bearer ${this.accessToken}`;
    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}${path}`, init);
    } catch {
      throw new ApiError(0, "OFFLINE");
    }
    if (response.status === 401 && this.refreshToken && !isRetry && !path.endsWith("/refresh")) {
      const refreshed = await this.refresh();
      if (refreshed) return this.request(method, path, body, true);
    }
    if (response.status === 204) return undefined as T;
    const text = await response.text();
    const payload = text ? (JSON.parse(text) as { error?: { code?: string } }) : {};
    if (!response.ok) throw new ApiError(response.status, payload.error?.code ?? "INTERNAL");
    return payload as T;
  }

  private async refresh(): Promise<boolean> {
    if (!this.refreshToken) return false;
    const response = await fetch(`${this.baseUrl}${this.refreshPath}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ refreshToken: this.refreshToken }),
    });
    if (!response.ok) {
      this.setTokens(null);
      return false;
    }
    const tokens = (await response.json()) as TokenPair;
    this.setTokens(tokens);
    return true;
  }
}

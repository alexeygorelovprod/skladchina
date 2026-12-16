import { ApiClient, ApiError, type TokenPair } from "@skladchina/api-client";

declare global {
  interface Window {
    SKLADCHINA_API?: string;
  }
}

export const API_URL = window.SKLADCHINA_API || "http://127.0.0.1:4000";
const STORAGE_KEY = "skladchina.admin";

export const api = new ApiClient(API_URL, "/admin/auth/refresh");

const saved = localStorage.getItem(STORAGE_KEY);
if (saved) {
  try {
    api.setTokens(JSON.parse(saved) as TokenPair);
  } catch {
    localStorage.removeItem(STORAGE_KEY);
  }
}

export function saveTokens(tokens: TokenPair | null): void {
  api.setTokens(tokens);
  if (tokens) localStorage.setItem(STORAGE_KEY, JSON.stringify(tokens));
  else localStorage.removeItem(STORAGE_KEY);
}

export function loggedIn(): boolean {
  return Boolean(api.getAccessToken());
}

export async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  try {
    const result = await api.request<T>(method, path, body);
    const accessToken = api.getAccessToken();
    const refreshToken = api.getRefreshToken();
    if (accessToken && refreshToken) saveTokens({ accessToken, refreshToken });
    return result;
  } catch (error) {
    if (!api.getAccessToken()) saveTokens(null);
    throw error;
  }
}

export function errorCode(error: unknown): string {
  return error instanceof ApiError ? error.code : "INTERNAL";
}

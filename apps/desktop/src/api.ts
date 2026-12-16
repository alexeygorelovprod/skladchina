import { ApiClient, ApiError, type TokenPair } from "@skladchina/api-client";

declare global {
  interface Window {
    SKLADCHINA_API?: string;
  }
}

export const API_URL = window.SKLADCHINA_API || "http://127.0.0.1:4000";
const STORAGE_KEY = "skladchina.user";

export const api = new ApiClient(API_URL, "/auth/refresh");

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

function remember(): void {
  const accessToken = api.getAccessToken();
  const refreshToken = api.getRefreshToken();
  if (accessToken && refreshToken) saveTokens({ accessToken, refreshToken });
}

export async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  try {
    const result = await api.request<T>(method, path, body);
    remember();
    return result;
  } catch (error) {
    if (!api.getAccessToken()) saveTokens(null);
    throw error;
  }
}

export function errorText(error: unknown): string {
  if (error instanceof ApiError) return error.code;
  return "INTERNAL";
}

export async function downloadFile(id: string, name: string): Promise<void> {
  const token = api.getAccessToken();
  const response = await fetch(`${API_URL}/files/${id}`, {
    headers: token ? { authorization: `Bearer ${token}` } : {},
  });
  if (!response.ok) throw new ApiError(response.status, "NOT_FOUND");
  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  URL.revokeObjectURL(url);
}

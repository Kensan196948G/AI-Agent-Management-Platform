export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export const badRequest = (message: string, details?: unknown) => new ApiError(400, 'VALIDATION_ERROR', message, details);
export const unauthorized = (message = 'ログインが必要です') => new ApiError(401, 'UNAUTHORIZED', message);
export const forbidden = (message = 'この操作は許可されていません') => new ApiError(403, 'FORBIDDEN', message);
export const notFound = (message = '対象が見つかりません') => new ApiError(404, 'NOT_FOUND', message);
export const conflict = (message: string, details?: unknown) => new ApiError(409, 'CONFLICT', message, details);
export const tooMany = (message = '試行回数が多すぎます。しばらく待ってから再試行してください') =>
  new ApiError(429, 'RATE_LIMITED', message);

export class ApiError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    message: string,
  ) {
    super(message)
  }
}

export function unauthorized() {
  return new ApiError(401, 'unauthorized', 'Please log in again.')
}

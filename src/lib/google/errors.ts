export class AuthRequiredError extends Error {
  constructor(message = 'Google sign-in required') {
    super(message)
    this.name = 'AuthRequiredError'
  }
}

export class NetworkError extends Error {
  constructor(message = 'Network unavailable') {
    super(message)
    this.name = 'NetworkError'
  }
}

// this_file: tests/opencli-fixture.js
import { mock } from 'bun:test';

export const definitions = new Map();
export const Strategy = { PUBLIC: 'public', LOCAL: 'local', COOKIE: 'cookie', UI: 'ui', INTERCEPT: 'intercept' };

export class ArgumentError extends Error {
  code = 'ARGUMENT';
  exitCode = 2;
}

export class EmptyResultError extends Error {
  code = 'EMPTY_RESULT';
  exitCode = 66;
}

export class AuthRequiredError extends Error {
  code = 'AUTH_REQUIRED';
  exitCode = 77;
  // Same signature as @jackwener/opencli/errors (src/errors.ts): domain, message, hint.
  constructor(domain, message, hint) {
    super(message ?? `Sign in to ${domain}`);
    this.domain = domain;
    this.hint = hint ?? `Please open Chrome or Chromium and log in to https://${domain}`;
  }
}

export class TimeoutError extends Error {
  code = 'TIMEOUT';
  exitCode = 75;
  constructor(label, seconds) {
    super(`${label} timed out after ${seconds}s`);
  }
}

export class CommandExecutionError extends Error {
  code = 'COMMAND_EXEC';
  exitCode = 1;
}

export class CliError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
    this.exitCode = 1;
  }
}

// Production imports use OpenCLI. Tests register its commands without loading a real CLI.
mock.module('@jackwener/opencli/registry', () => ({
  Strategy,
  cli: (definition) => {
    definitions.set(`${definition.site}/${definition.name}`, definition);
    return definition;
  },
}));
mock.module('@jackwener/opencli/errors', () => ({
  ArgumentError, AuthRequiredError, CliError, CommandExecutionError, EmptyResultError, TimeoutError,
}));

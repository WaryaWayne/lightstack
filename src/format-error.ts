import { Schema } from "effect";
import { CommandExecutionError } from "./errors.js";
import type { RouteErrorKind } from "./types.js";

const formatError = (error: unknown): string => {
  const tagged = taggedError(error);

  if (tagged !== undefined) {
    if (
      tagged._tag === "CliUsageError" ||
      tagged._tag === "RouteTreeNotFoundError" ||
      tagged._tag === "RouteTreeParseError" ||
      tagged._tag === "FileSystemError" ||
      tagged._tag === "LighthouseCliError"
    ) {
      return `lightstack: ${tagged.message}`;
    }

    if (Schema.is(CommandExecutionError)(error)) {
      return commandErrorText(error);
    }
  }

  return error instanceof Error ? error.stack ?? error.message : String(error);
};

const taggedError = (
  error: unknown,
): { readonly _tag: string; readonly message: string } | undefined => {
  if (typeof error !== "object" || error === null) {
    return undefined;
  }

  const tag = Reflect.get(error, "_tag");
  const message = Reflect.get(error, "message");

  return typeof tag === "string" && typeof message === "string"
    ? { _tag: tag, message }
    : undefined;
};

export const commandErrorText = (error: unknown): string => {
  if (Schema.is(CommandExecutionError)(error)) {
    return [
      error.message,
      error.stdout === "" ? undefined : error.stdout,
      error.stderr === "" ? undefined : error.stderr,
    ]
      .filter(Boolean)
      .join("\n\n");
  }

  return formatError(error);
};

export const classifyRouteError = (errorText: string): RouteErrorKind => {
  if (appHttpPattern.test(errorText)) {
    return "app-http";
  }

  if (browserToolPattern.test(errorText)) {
    return "browser-tool";
  }

  if (networkPattern.test(errorText)) {
    return "network";
  }

  return "unknown";
};

const appHttpPattern =
  /\b(?:HTTP\/\d(?:\.\d)?\s+[45]\d\d|status(?:\s+code)?[:=\s]+["']?[45]\d\d\b|statusCode["']?\s*:\s*[45]\d\d\b)/i;

const browserToolPattern =
  /\b(?:WebSocket|ws:\/\/|DevTools|ChromeLauncher|Chromium|puppeteer|CDP|protocol error|target closed|browser process|failed to launch|listen EPERM|unable to connect to Chrome|no usable sandbox)\b/i;

const networkPattern =
  /\b(?:ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ECONNRESET|ECONNREFUSED|ECONNABORTED|EHOSTUNREACH|ERR_CONNECTION_REFUSED|ERR_NAME_NOT_RESOLVED|ERR_INTERNET_DISCONNECTED|ERR_TIMED_OUT|ERR_NETWORK_CHANGED|ERR_ADDRESS_UNREACHABLE|net::ERR_[A-Z_]+)\b/i;

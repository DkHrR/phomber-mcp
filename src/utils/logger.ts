export const LOG_LEVELS = ["silent", "error", "warn", "info"] as const;

export type LogLevel = (typeof LOG_LEVELS)[number];

const LEVEL_PRIORITY: Readonly<Record<LogLevel, number>> = {
  silent: 0,
  error: 1,
  warn: 2,
  info: 3,
};

const MAX_LOG_MESSAGE_LENGTH = 512;

// Strips ANSI escape sequences and C0/C1 control characters (including CR/LF)
// so diagnostic lines on stderr stay single-line and free of terminal spoofing.
function sanitizeLogMessage(message: string): string {
  const withoutAnsi = message.replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, "");
  const singleLine = withoutAnsi.replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ").trim();
  if (singleLine.length <= MAX_LOG_MESSAGE_LENGTH) {
    return singleLine;
  }
  return `${singleLine.slice(0, MAX_LOG_MESSAGE_LENGTH)}...`;
}

export interface Logger {
  error(message: string): void;
  warn(message: string): void;
  info(message: string): void;
}

export interface StderrLoggerOptions {
  readonly write?: (chunk: string) => void;
}

/**
 * Creates a diagnostic logger that writes exclusively to `stderr` (never `stdout`).
 * Callers must pass static, sanitized messages — never tool arguments, report
 * contents, credentials, or host paths.
 */
export function createStderrLogger(
  level: LogLevel = "error",
  options: StderrLoggerOptions = {},
): Logger {
  const threshold = LEVEL_PRIORITY[level];
  const writeChunk =
    options.write ??
    ((chunk: string): void => {
      process.stderr.write(chunk);
    });

  const emit = (entryLevel: Exclude<LogLevel, "silent">, message: string): void => {
    if (LEVEL_PRIORITY[entryLevel] > threshold) {
      return;
    }
    const clean = sanitizeLogMessage(message);
    writeChunk(`[phomber-mcp:${entryLevel}] ${clean}\n`);
  };

  return Object.freeze({
    error: (message: string) => emit("error", message),
    warn: (message: string) => emit("warn", message),
    info: (message: string) => emit("info", message),
  });
}

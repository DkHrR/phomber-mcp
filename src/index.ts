#!/usr/bin/env node
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { resolveMcpToolErrorCode } from "./errors/mcp-error-mapper.js";
import { createServer } from "./server.js";
import { createAppDependencies } from "./server/compose.js";
import { createStderrLogger, type Logger } from "./utils/logger.js";

function main(): void {
  let logger: Logger = createStderrLogger("error");
  let dependencies;

  try {
    dependencies = createAppDependencies();
    logger = dependencies.logger;
  } catch (error: unknown) {
    const code = resolveMcpToolErrorCode(error);
    logger.error(`Fatal startup error (${code}).`);
    process.exitCode = 1;
    return;
  }

  let closing = false;
  let handle: ReturnType<typeof serveStdio>;

  const cleanupSignals = (): void => {
    process.removeListener("SIGINT", onSignal);
    process.removeListener("SIGTERM", onSignal);
  };

  const onSignal = (): void => {
    if (closing) {
      return;
    }
    closing = true;
    cleanupSignals();
    void handle.close().catch(() => {
      logger.error("Failed to close STDIO server cleanly.");
      process.exitCode = 1;
    });
  };

  try {
    handle = serveStdio(() => createServer({ dependencies }), {
      onerror: () => {
        logger.error("STDIO transport error.");
      },
    });
  } catch (error: unknown) {
    const code = resolveMcpToolErrorCode(error);
    logger.error(`Fatal startup error (${code}).`);
    process.exitCode = 1;
    return;
  }

  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);
}

main();

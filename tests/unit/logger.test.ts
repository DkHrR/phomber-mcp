import { describe, expect, it, vi } from "vitest";
import { createStderrLogger } from "../../src/utils/logger.js";

describe("createStderrLogger", () => {
  it("writes only to stderr and never to stdout", () => {
    const stderrSpy = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    const stdoutSpy = vi.spyOn(process.stdout, "write").mockReturnValue(true);

    try {
      const logger = createStderrLogger("warn");
      logger.info("should be filtered");
      logger.warn("warning message");
      logger.error("error message");

      expect(stdoutSpy).not.toHaveBeenCalled();
      expect(stderrSpy).toHaveBeenCalledTimes(2);
      expect(stderrSpy.mock.calls[0]?.[0]).toBe("[phomber-mcp:warn] warning message\n");
      expect(stderrSpy.mock.calls[1]?.[0]).toBe("[phomber-mcp:error] error message\n");
    } finally {
      stderrSpy.mockRestore();
      stdoutSpy.mockRestore();
    }
  });

  it("suppresses all output when set to silent", () => {
    const stderrSpy = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    try {
      const logger = createStderrLogger("silent");
      logger.error("suppressed");
      expect(stderrSpy).not.toHaveBeenCalled();
    } finally {
      stderrSpy.mockRestore();
    }
  });

  it("strips ANSI sequences, control chars, newlines, and truncates long lines", () => {
    const lines: string[] = [];
    const logger = createStderrLogger("info", { write: (chunk) => lines.push(chunk) });

    logger.info("ok\u001b[31mred\u001b[0m\r\ninjected\tline");
    expect(lines[0]).toBe("[phomber-mcp:info] okred injected line\n");

    logger.error("x".repeat(600));
    expect(lines[1]?.length).toBeLessThan(560);
    expect(lines[1]?.endsWith("...\n")).toBe(true);
  });
});

import { randomUUID } from "node:crypto";
import type { NextFunction, Request, Response } from "express";

export type LogLine = (line: string) => void;

/** Replaces `token=` values: SSE clients must pass the gateway token in the query string. */
export function redactUrl(url: string): string {
  return url.replace(/([?&]token=)[^&]*/g, "$1[redacted]");
}

/**
 * Assigns each request an id (honouring a sane inbound `X-Request-Id`), echoes it back, and logs
 * one line when the response finishes. For long-lived SSE streams that is when the client leaves.
 */
export function requestLog(log: LogLine) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const inbound = req.header("x-request-id");
    const id = inbound && /^[\w.-]{1,64}$/.test(inbound) ? inbound : randomUUID();
    res.setHeader("X-Request-Id", id);
    const started = Date.now();
    res.on("finish", () => {
      log(
        `${id} ${req.method} ${redactUrl(req.originalUrl)} ${res.statusCode} ${Date.now() - started}ms`,
      );
    });
    next();
  };
}

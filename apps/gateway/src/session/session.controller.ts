import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  Post,
  Req,
  Res,
} from "@nestjs/common";
import {
  parseResumeSeq,
  toSseFrame,
  type CreateSessionRequest,
  type PromptRequest,
  type PromptResponse,
  type SessionDetail,
  type SessionView,
} from "@repo/shared";
import type { Request, Response } from "express";
import { SessionNotFoundError } from "../runtime/default-session-runtime";
import { TurnInProgressError, type SessionRuntime } from "../runtime/session-runtime";
import { RUNTIME } from "../tokens";
import { SessionService } from "./session.service";

const HEARTBEAT_MS = 15_000;

@Controller("sessions")
export class SessionController {
  constructor(
    @Inject(SessionService) private readonly sessions: SessionService,
    @Inject(RUNTIME) private readonly runtime: SessionRuntime,
  ) {}

  @Get()
  list(): SessionView[] {
    return this.sessions.list();
  }

  @Post()
  create(@Body() body: CreateSessionRequest): SessionView {
    return this.sessions.create(body ?? {});
  }

  @Get(":id")
  detail(@Param("id") id: string): SessionDetail {
    return this.sessions.detail(id);
  }

  @Post(":id/prompt")
  @HttpCode(202)
  async prompt(@Param("id") id: string, @Body() body: PromptRequest): Promise<PromptResponse> {
    if (typeof body?.text !== "string" || !body.text.trim()) {
      throw new BadRequestException("text is required");
    }
    try {
      return await this.runtime.prompt(id, body.text);
    } catch (err) {
      if (err instanceof TurnInProgressError) throw new ConflictException(err.message);
      if (err instanceof SessionNotFoundError) throw new NotFoundException(err.message);
      throw err;
    }
  }

  @Post(":id/cancel")
  @HttpCode(204)
  async cancel(@Param("id") id: string): Promise<void> {
    this.sessions.assertExists(id);
    await this.runtime.cancel(id);
  }

  @Delete(":id")
  @HttpCode(204)
  async remove(@Param("id") id: string): Promise<void> {
    await this.sessions.remove(id);
  }

  /**
   * SSE: replays events after `Last-Event-ID` (or `?after=`), then streams live ones.
   * EventSource reconnects send Last-Event-ID automatically (INIT.md §5.3).
   */
  @Get(":id/stream")
  async stream(@Param("id") id: string, @Req() req: Request, @Res() res: Response): Promise<void> {
    this.sessions.assertExists(id);
    const after = parseResumeSeq(
      req.header("last-event-id") ?? (typeof req.query.after === "string" ? req.query.after : null),
    );
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    res.write(": connected\n\n");

    const ac = new AbortController();
    const heartbeat = setInterval(() => res.write(": ping\n\n"), HEARTBEAT_MS);
    req.on("close", () => ac.abort());
    try {
      for await (const e of this.runtime.subscribe(id, after, ac.signal)) {
        res.write(toSseFrame(e));
      }
    } finally {
      clearInterval(heartbeat);
      res.end();
    }
  }
}

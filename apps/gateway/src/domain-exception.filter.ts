import {
  ConflictException,
  Catch,
  NotFoundException,
  type ArgumentsHost,
  type ExceptionFilter,
  type HttpException,
} from "@nestjs/common";
import type { Response } from "express";
import { SessionNotFoundError } from "./runtime/default-session-runtime";
import { TurnInProgressError } from "./runtime/session-runtime";

/** Domain error class -> HTTP exception. Add a row here instead of a try/catch in a controller. */
const DOMAIN_ERRORS: ReadonlyArray<[new (...args: never[]) => Error, (e: Error) => HttpException]> =
  [
    [TurnInProgressError, (e) => new ConflictException(e.message)],
    [SessionNotFoundError, (e) => new NotFoundException(e.message)],
  ];

/**
 * Translates runtime domain errors into the standard Nest error body, so every route reports
 * them the same way (409 turn in progress, 404 unknown session) without per-route handling.
 */
@Catch(...DOMAIN_ERRORS.map(([type]) => type))
export class DomainExceptionFilter implements ExceptionFilter {
  catch(error: Error, host: ArgumentsHost): void {
    const http = DOMAIN_ERRORS.find(([type]) => error instanceof type)![1](error);
    host.switchToHttp().getResponse<Response>().status(http.getStatus()).json(http.getResponse());
  }
}

import { timingSafeEqual } from "node:crypto";
import {
  Inject,
  Injectable,
  UnauthorizedException,
  type CanActivate,
  type ExecutionContext,
} from "@nestjs/common";
import type { Request } from "express";
import type { GatewayConfig } from "./config";
import { CONFIG } from "./tokens";

/**
 * Single-user bearer auth (INIT.md §8.6). EventSource cannot set headers, so `?token=` is also
 * accepted. `/api/health` is always public.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(@Inject(CONFIG) private readonly config: GatewayConfig) {}

  canActivate(ctx: ExecutionContext): boolean {
    const expected = this.config.gatewayToken;
    if (!expected) return true;
    const req = ctx.switchToHttp().getRequest<Request>();
    if (req.path === "/api/health") return true;
    const header = req.header("authorization");
    const presented = header?.startsWith("Bearer ")
      ? header.slice(7)
      : typeof req.query.token === "string"
        ? req.query.token
        : "";
    if (!safeEqual(presented, expected)) throw new UnauthorizedException();
    return true;
  }
}

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

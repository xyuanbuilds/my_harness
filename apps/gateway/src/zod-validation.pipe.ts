import { BadRequestException, type PipeTransform } from "@nestjs/common";
import type { ZodType } from "zod";

/**
 * Validates a request payload against a zod schema (usually from `@repo/shared`) and returns the
 * parsed value. Failures become a 400 listing every problem. Use as `@Body(new ZodPipe(schema))`.
 */
export class ZodPipe<T> implements PipeTransform<unknown, T> {
  constructor(private readonly schema: ZodType<T>) {}

  transform(value: unknown): T {
    const result = this.schema.safeParse(value ?? {});
    if (result.success) return result.data;
    throw new BadRequestException(result.error.issues.map((i) => i.message));
  }
}

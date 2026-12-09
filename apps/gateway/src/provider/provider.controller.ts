import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post } from "@nestjs/common";
import {
  upsertProviderRequestSchema,
  type ProviderView,
  type TestProviderResponse,
  type UpsertProviderRequest,
} from "@repo/shared";
import { ZodPipe } from "../zod-validation.pipe";
import { ProviderService } from "./provider.service";

@Controller("providers")
export class ProviderController {
  constructor(@Inject(ProviderService) private readonly providers: ProviderService) {}

  @Get()
  list(): ProviderView[] {
    return this.providers.list();
  }

  /** Create, or update when `id` is set. Omit `apiKey` on update to keep the stored key. */
  @Post()
  upsert(
    @Body(new ZodPipe(upsertProviderRequestSchema)) body: UpsertProviderRequest,
  ): ProviderView {
    return this.providers.upsert(body);
  }

  @Post(":id/test")
  @HttpCode(200)
  test(@Param("id") id: string): Promise<TestProviderResponse> {
    return this.providers.test(id);
  }

  @Delete(":id")
  @HttpCode(204)
  remove(@Param("id") id: string): void {
    this.providers.remove(id);
  }
}

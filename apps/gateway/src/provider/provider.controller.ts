import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post } from "@nestjs/common";
import type { ProviderView, TestProviderResponse, UpsertProviderRequest } from "@repo/shared";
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
  upsert(@Body() body: UpsertProviderRequest): ProviderView {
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

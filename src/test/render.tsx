import type { ReactElement, ReactNode } from "react";
import { render } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { PipelineProvider } from "@/features/live/usePipeline";
import { TooltipProvider } from "@/components/ui/tooltip";

export function createTestQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: 0, gcTime: Infinity }, mutations: { retry: false } },
  });
}

export interface RenderOptions {
  client?: QueryClient;
  pipeline?: boolean;
}

/** 用 QueryClient + Tooltip（可选 PipelineProvider）包裹组件；每个测试独立 QueryClient 避免缓存串扰。 */
export function renderWithProviders(ui: ReactElement, { client = createTestQueryClient(), pipeline = false }: RenderOptions = {}) {
  const content: ReactNode = pipeline ? <PipelineProvider>{ui}</PipelineProvider> : ui;
  return {
    client,
    ...render(
      <QueryClientProvider client={client}>
        <TooltipProvider>{content}</TooltipProvider>
      </QueryClientProvider>,
    ),
  };
}

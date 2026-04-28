import type { Provider, ProviderRequest, ProviderResponse } from './Provider.js';

export function createMockProvider(maxConcurrency = 100): Provider {
  return {
    name: 'mock',
    mode: 'stateless-http',
    maxConcurrency,
    async health() {
      return { ok: true, detail: 'mock provider ready' };
    },
    async complete(request: ProviderRequest): Promise<ProviderResponse> {
      const ids = [...request.prompt.matchAll(/id:\s*(\d+)/g)].map(match => Number(match[1]));

      if (ids.length > 0) {
        const response = ids.map(id => ({
          signal_id: id,
          task_family: 'mock task family',
          function_group: 'mock function group',
          actor_role_normalized: 'mock actor',
          actor_department: 'operations',
          actor_seniority: 'unknown',
          buyer_role_normalized: 'operations manager',
          industry_bucket: 'real estate and property management',
          category_slug: null,
          object_artifact_type: 'property record',
          trigger_event_type: 'mock trigger',
          source_system_type: 'source system',
          destination_system_type: 'destination system',
          system_boundary: 'source system → destination system',
          failure_mode_type: 'manual re-entry',
          workaround_type: 'spreadsheet workaround',
          data_shape: 'semi-structured',
          current_tool_category: 'spreadsheet',
          compliance_impact: 0,
          financial_impact: 0,
          customer_impact: 0,
          wedge_context_phrase: 'mock wedge context',
          confidence: 0.75,
          rationale: 'Mock gateway response for integration testing.',
        }));

        return {
          text: JSON.stringify(response),
          finishReason: 'stop',
          model: request.model,
          cachedTokens: 0,
          usage: { inputTokens: null, outputTokens: null, totalTokens: null },
          payload: { provider: 'mock', signalCount: ids.length },
        };
      }

      return {
        text: `Mock response for: ${request.prompt.slice(0, 120)}`,
        finishReason: 'stop',
        model: request.model,
        cachedTokens: 0,
        usage: { inputTokens: null, outputTokens: null, totalTokens: null },
        payload: { provider: 'mock' },
      };
    },
  };
}

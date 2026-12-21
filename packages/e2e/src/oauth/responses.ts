import type { LanguageModelV4, LanguageModelV4CallOptions } from '@ai-sdk/provider';

export function withoutServerStorage(model: LanguageModelV4): LanguageModelV4 {
  const storeOff = (options: LanguageModelV4CallOptions): LanguageModelV4CallOptions => ({
    ...options,
    providerOptions: { ...options.providerOptions, openai: { ...options.providerOptions?.['openai'], store: false } },
  });
  return {
    specificationVersion: model.specificationVersion,
    provider: model.provider,
    modelId: model.modelId,
    get supportedUrls() {
      return model.supportedUrls;
    },
    doGenerate: (options) => model.doGenerate(storeOff(options)),
    doStream: (options) => model.doStream(storeOff(options)),
  };
}

import { z } from "zod";
import {
  createModels,
  createProvider,
  getSupportedThinkingLevels,
  envApiKeyAuth,
} from "@earendil-works/pi-ai";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import { openAIResponsesApi } from "@earendil-works/pi-ai/api/openai-responses.lazy";
import { anthropicMessagesApi } from "@earendil-works/pi-ai/api/anthropic-messages.lazy";
import { openaiProvider } from "@earendil-works/pi-ai/providers/openai";
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
import { googleProvider } from "@earendil-works/pi-ai/providers/google";
import { deepseekProvider } from "@earendil-works/pi-ai/providers/deepseek";
import { opencodeGoProvider } from "@earendil-works/pi-ai/providers/opencode-go";
import { openrouterProvider } from "@earendil-works/pi-ai/providers/openrouter";
import { xaiProvider } from "@earendil-works/pi-ai/providers/xai";
import { groqProvider } from "@earendil-works/pi-ai/providers/groq";
import { mistralProvider } from "@earendil-works/pi-ai/providers/mistral";
import { moonshotaiCnProvider } from "@earendil-works/pi-ai/providers/moonshotai-cn";
import { minimaxCnProvider } from "@earendil-works/pi-ai/providers/minimax-cn";
import { zaiProvider } from "@earendil-works/pi-ai/providers/zai";
import { ensure, uid, type Store } from "../storage/index.ts";
import { apiKey, Credentials } from "../storage/credentials.ts";
import { inferContextWindow } from "../context/usage.ts";
import {
  formatPiBackend,
  parseBackend,
  providerPresets,
  type ProviderPresetId,
} from "../contracts/models.ts";

const presetFactories = {
  openai: openaiProvider,
  anthropic: anthropicProvider,
  google: googleProvider,
  deepseek: deepseekProvider,
  "opencode-go": opencodeGoProvider,
  openrouter: openrouterProvider,
  xai: xaiProvider,
  "moonshotai-cn": moonshotaiCnProvider,
  "minimax-cn": minimaxCnProvider,
  zai: zaiProvider,
  mistral: mistralProvider,
  groq: groqProvider,
} satisfies Record<ProviderPresetId, unknown>;
const customSchema = z
  .object({
    name: z.string().trim().min(1).max(60),
    baseUrl: z
      .string()
      .trim()
      .url()
      .max(600)
      .refine((raw) => {
        if (!URL.canParse(raw)) return false;
        const url = new URL(raw);
        return (
          !url.username &&
          !url.password &&
          !url.hash &&
          ["https:", "http:"].includes(url.protocol)
        );
      }, "Use an HTTP(S) URL without embedded credentials")
      .transform((value) =>
        value.includes("?") ? value : value.replace(/\/+$/, ""),
      ),
    api: z.enum([
      "openai-completions",
      "openai-responses",
      "anthropic-messages",
    ]),
    models: z
      .array(
        z
          .string()
          .trim()
          .min(1)
          .max(120)
          .regex(/^[\w.:/@+-]+$/),
      )
      .min(1)
      .max(100),
    reasoning: z.boolean().default(false),
    contextWindow: z.number().int().min(1024).max(10_000_000).optional(),
    maxTokens: z.number().int().min(256).max(1_000_000).optional(),
  })
  .strict();
type CustomDefinition = z.infer<typeof customSchema>;

export class Providers {
  catalog = createModels();
  readonly credentials: Credentials;
  env = new Map<string, string>();
  custom = new Map<string, CustomDefinition>();
  private disabled = new Map<string, CustomDefinition>();
  store?: Store;
  constructor(home: string, store?: Store) {
    this.store = store;
    this.credentials = new Credentials(home);
    for (const { id, env } of providerPresets) {
      const provider = presetFactories[id]();
      this.catalog.setProvider(provider);
      this.env.set(id, env);
    }
    for (const row of store?.all("modelProvider") || []) {
      if (row.enabled) {
        this.register(row.id, customSchema.parse(row.definition));
        continue;
      }
      const parsed = customSchema.safeParse(row.definition);
      if (parsed.success) this.disabled.set(row.id, parsed.data);
    }
  }
  private register(id: string, definition: CustomDefinition) {
    const {
      name,
      api,
      baseUrl,
      models,
      reasoning,
      contextWindow,
      maxTokens,
    } = definition;
    this.catalog.setProvider(
      createProvider({
        id,
        name,
        baseUrl,
        auth: { apiKey: envApiKeyAuth("API Key", []) },
        api:
          api === "openai-responses"
            ? openAIResponsesApi()
            : api === "anthropic-messages"
              ? anthropicMessagesApi()
              : openAICompletionsApi(),
        models: [...new Set(models)].map((model) => ({
          id: model,
          name: model,
          provider: id,
          api,
          baseUrl,
          reasoning,
          input: ["text", "image"],
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
          contextWindow: contextWindow ?? inferContextWindow(model) ?? 128_000,
          maxTokens: maxTokens ?? 16_384,
        })),
      }),
    );
    this.custom.set(id, definition);
    this.disabled.delete(id);
  }
  save(input: unknown) {
    const { id, definition, key, remove } = z
      .object({
        id: z.string().optional(),
        definition: customSchema.optional(),
        key: apiKey.optional(),
        remove: z.boolean().optional(),
      })
      .strict()
      .parse(input);
    const provider = id || uid("custom");
    if (id)
      ensure(
        this.custom.has(id) || this.disabled.has(id),
        "Custom provider not found",
      );
    if (remove) {
      ensure(id && this.store, "No provider specified");
      const store = this.store;
      const previous = this.custom.get(id) ?? this.disabled.get(id);
      store.tx(() => {
        store.patch(id, { enabled: false });
        this.credentials.set(id, "");
      });
      this.custom.delete(id);
      if (previous) this.disabled.set(id, previous);
      this.catalog.deleteProvider(id);
      return { id };
    }
    ensure(definition && this.store, "Fill in the provider configuration");
    const previous = this.custom.get(provider) ?? this.disabled.get(provider);
    ensure(
      !this.catalog
        .getProviders()
        .some(
          (row) =>
            row.id !== provider &&
            row.name.toLowerCase() === definition.name.toLowerCase(),
        ),
      "Provider name already exists",
    );
    const store = this.store;
    store.tx(() => {
      store.put("modelProvider", { definition, enabled: true }, provider);
      // A saved custom key is valid only for the URL it was submitted for.
      if (key || (previous && previous.baseUrl !== definition.baseUrl))
        this.credentials.set(provider, key || "", definition.baseUrl);
    });
    this.register(provider, definition);
    return { id: provider };
  }
  setKey(id: string, key: string) {
    ensure(this.catalog.getProvider(id), "Unknown provider");
    this.credentials.set(id, key, this.custom.get(id)?.baseUrl);
    this.store?.emit("provider.updated", "", id);
  }
  private localKey(id: string) {
    return this.credentials.get(id, this.custom.get(id)?.baseUrl);
  }
  private envKey(id: string) {
    const env = this.env.get(id);
    return env ? process.env[env] || undefined : undefined;
  }
  key(id: string) {
    return this.localKey(id) || this.envKey(id);
  }
  configured() {
    return this.catalog
      .getProviders()
      .filter((provider) => this.key(provider.id))
      .map((provider) => provider.id);
  }
  providers() {
    const enabled = this.catalog.getProviders().map(({ id, name }) => {
      const local = this.localKey(id);
      const environment = this.envKey(id);
      return {
        id,
        name,
        env: this.env.get(id),
        connected: !!(local || environment),
        keySource: local
          ? "local"
          : environment
            ? "environment"
            : "none",
        hasEnvironmentKey: !!environment,
        definition: this.custom.get(id),
        models: this.catalog.getModels(id).map((model) => model.id),
      };
    });
    const disabled = [...this.disabled].map(([id, definition]) => ({
      id,
      name: definition.name,
      env: undefined,
      connected: false,
      keySource: "none",
      hasEnvironmentKey: false,
      definition,
      models: definition.models,
    }));
    return [...enabled, ...disabled];
  }
  availableModels() {
    return this.catalog
      .getProviders()
      .flatMap(({ id }) =>
        this.catalog
          .getModels(id)
          .map((model) => formatPiBackend(id, model.id)),
      );
  }
  piModel(backend: string) {
    const parsed = parseBackend(backend);
    const name = parsed.provider;
    const modelId = parsed.model;
    ensure(
      parsed.transport === "pi" &&
        name &&
        modelId,
      "Model is not registered; choose it again in settings",
    );
    const model = this.catalog.getModel(name, modelId);
    ensure(model, "Model is not registered; choose it again in settings");
    return {
      name,
      model,
      models: this.catalog,
      levels: getSupportedThinkingLevels(model),
    };
  }
}

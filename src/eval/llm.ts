/**
 * Provider-agnostic LLM client for the opt-in eval features (ADR-014).
 * Speaks the OpenAI-compatible chat-completions protocol via native fetch —
 * zero dependencies. The deterministic eval path never imports this module
 * with any effect: no network happens unless the user explicitly invokes an
 * LLM feature and passes the consent gate.
 */

export interface LlmProvider {
  /** Preset name or 'custom'. */
  name: string;
  baseUrl: string;
  /** Env var holding the API key; empty string = no key needed (ollama). */
  keyEnv: string;
  defaultModel: string;
  /** True when requests stay on this machine. */
  local: boolean;
}

export const PRESETS: Record<string, LlmProvider> = {
  nim: {
    name: 'nim',
    baseUrl: 'https://integrate.api.nvidia.com/v1',
    keyEnv: 'NVIDIA_API_KEY',
    defaultModel: 'meta/llama-3.3-70b-instruct',
    local: false,
  },
  ollama: {
    name: 'ollama',
    baseUrl: 'http://localhost:11434/v1',
    keyEnv: '',
    defaultModel: '', // must be supplied via --llm-model
    local: true,
  },
  openai: {
    name: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    keyEnv: 'OPENAI_API_KEY',
    defaultModel: '', // must be supplied via --llm-model
    local: false,
  },
};

export interface LlmConfig {
  provider: LlmProvider;
  model: string;
}

export function resolveLlm(opts: {
  llm?: string;
  llmModel?: string;
  llmBaseUrl?: string;
  llmKeyEnv?: string;
}): LlmConfig {
  let provider: LlmProvider;
  if (opts.llmBaseUrl) {
    provider = {
      name: 'custom',
      baseUrl: opts.llmBaseUrl.replace(/\/$/, ''),
      keyEnv: opts.llmKeyEnv ?? '',
      defaultModel: '',
      local: /^https?:\/\/(localhost|127\.0\.0\.1)[:/]/.test(opts.llmBaseUrl),
    };
  } else {
    const preset = PRESETS[opts.llm ?? 'nim'];
    if (!preset) {
      throw new Error(
        `corelore: unknown --llm preset "${opts.llm}" — use ${Object.keys(PRESETS).join(' | ')} or --llm-base-url`,
      );
    }
    provider = preset;
  }
  const model = opts.llmModel ?? provider.defaultModel;
  if (!model) {
    throw new Error(
      `corelore: --llm ${provider.name} needs --llm-model <id> (no default model for this provider)`,
    );
  }
  return { provider, model };
}

/** Fails loud BEFORE any doc content is read for sending. */
export function requireAccess(cfg: LlmConfig, feature: string): string | undefined {
  if (!cfg.provider.local && process.env['CORELORE_OFFLINE']) {
    throw new Error(
      `corelore: ${feature} needs network access to ${cfg.provider.baseUrl}, but CORELORE_OFFLINE=1 is set. ` +
        `Use --llm ollama for a fully local run, or unset CORELORE_OFFLINE.`,
    );
  }
  if (!cfg.provider.keyEnv) return undefined;
  const key = process.env[cfg.provider.keyEnv];
  if (!key) {
    const hint =
      cfg.provider.name === 'nim'
        ? ' (free credits at build.nvidia.com)'
        : '';
    throw new Error(
      `corelore: ${feature} needs ${cfg.provider.keyEnv}${hint} — this feature sends parts of your docs ` +
        `to ${cfg.provider.baseUrl} under your own key and is strictly opt-in. Export the key, ` +
        `use --llm ollama to keep everything local, or skip this feature.`,
    );
  }
  return key;
}

export interface CompleteOpts {
  system: string;
  maxTokens?: number;
}

export interface CompleteResult {
  text: string;
  usage: { input: number; output: number };
}

/** The test seam: everything above the transport takes a CompleteFn. */
export type CompleteFn = (userContent: string, opts: CompleteOpts) => Promise<CompleteResult>;

const RETRYABLE = new Set([429, 500, 502, 503, 529]);
const MAX_ATTEMPTS = 3;

export function makeComplete(cfg: LlmConfig, feature: string): CompleteFn {
  const key = requireAccess(cfg, feature);
  return async (userContent, opts) => {
    let lastError = '';
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      let res: Response;
      try {
        res = await fetch(`${cfg.provider.baseUrl}/chat/completions`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            ...(key ? { authorization: `Bearer ${key}` } : {}),
          },
          body: JSON.stringify({
            model: cfg.model,
            messages: [
              { role: 'system', content: opts.system },
              { role: 'user', content: userContent },
            ],
            max_tokens: opts.maxTokens ?? 4000,
            temperature: 0,
          }),
        });
      } catch (err) {
        throw new Error(
          `corelore: cannot reach ${cfg.provider.baseUrl} — ${cfg.provider.local ? 'is ollama running? (`ollama serve`)' : 'check your network/proxy'}. ` +
            `(${err instanceof Error ? err.message : String(err)})`,
        );
      }
      if (res.ok) {
        const body = (await res.json()) as {
          choices?: { message?: { content?: string } }[];
          usage?: { prompt_tokens?: number; completion_tokens?: number };
        };
        const text = body.choices?.[0]?.message?.content;
        if (typeof text !== 'string') {
          throw new Error(`corelore: ${cfg.provider.name} returned an unexpected response shape (no message content)`);
        }
        return {
          text,
          usage: { input: body.usage?.prompt_tokens ?? 0, output: body.usage?.completion_tokens ?? 0 },
        };
      }
      if (res.status === 401 || res.status === 403) {
        throw new Error(
          `corelore: ${cfg.provider.name} rejected the key in ${cfg.provider.keyEnv || 'the request'} (${res.status})`,
        );
      }
      lastError = `${res.status} ${await res.text().catch(() => '')}`.slice(0, 300);
      if (!RETRYABLE.has(res.status) || attempt === MAX_ATTEMPTS) break;
      await new Promise((r) => setTimeout(r, 1000 * 2 ** (attempt - 1)));
    }
    throw new Error(
      `corelore: ${cfg.provider.name} request failed after ${MAX_ATTEMPTS} attempts (${lastError}) — ` +
        `completed work is cached; re-running resumes where you left off.`,
    );
  };
}

/** Extract the first JSON object/array from a model response (tolerates ``` fences and prose). */
export function extractJson(text: string): unknown {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(text);
  const candidate = fenced?.[1] ?? text;
  const start = candidate.search(/[[{]/);
  if (start === -1) throw new Error('no JSON found in model response');
  // Walk to the matching close bracket to trim trailing prose.
  const open = candidate[start];
  const close = open === '{' ? '}' : ']';
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < candidate.length; i++) {
    const ch = candidate[i];
    if (escaped) {
      escaped = false;
    } else if (ch === '\\') {
      escaped = true;
    } else if (ch === '"') {
      inString = !inString;
    } else if (!inString) {
      if (ch === open) depth++;
      else if (ch === close) {
        depth--;
        if (depth === 0) return JSON.parse(candidate.slice(start, i + 1));
      }
    }
  }
  throw new Error('unterminated JSON in model response');
}

import { afterEach, describe, expect, it } from 'vitest';
import { PRESETS, extractJson, requireAccess, resolveLlm } from './llm.js';

afterEach(() => {
  delete process.env['CORELORE_OFFLINE'];
  delete process.env['NVIDIA_API_KEY'];
});

describe('resolveLlm', () => {
  it('defaults to NIM with the pinned model', () => {
    const cfg = resolveLlm({});
    expect(cfg.provider.name).toBe('nim');
    expect(cfg.model).toBe(PRESETS['nim']?.defaultModel);
  });

  it('ollama requires an explicit model and is local', () => {
    expect(() => resolveLlm({ llm: 'ollama' })).toThrow(/--llm-model/);
    const cfg = resolveLlm({ llm: 'ollama', llmModel: 'llama3.3' });
    expect(cfg.provider.local).toBe(true);
  });

  it('custom base-url wins over presets and detects localhost as local', () => {
    const cfg = resolveLlm({ llmBaseUrl: 'http://localhost:8000/v1/', llmModel: 'x' });
    expect(cfg.provider.name).toBe('custom');
    expect(cfg.provider.baseUrl).toBe('http://localhost:8000/v1');
    expect(cfg.provider.local).toBe(true);
  });

  it('rejects unknown presets loudly', () => {
    expect(() => resolveLlm({ llm: 'skynet' })).toThrow(/unknown --llm preset/);
  });
});

describe('requireAccess', () => {
  it('fails loud without the provider key, naming the env var and the local alternative', () => {
    const cfg = resolveLlm({});
    expect(() => requireAccess(cfg, 'eval init')).toThrow(/NVIDIA_API_KEY.*ollama/s);
  });

  it('refuses non-local providers under CORELORE_OFFLINE', () => {
    process.env['CORELORE_OFFLINE'] = '1';
    process.env['NVIDIA_API_KEY'] = 'k';
    expect(() => requireAccess(resolveLlm({}), 'eval init')).toThrow(/CORELORE_OFFLINE/);
  });

  it('allows ollama offline with no key', () => {
    process.env['CORELORE_OFFLINE'] = '1';
    const cfg = resolveLlm({ llm: 'ollama', llmModel: 'llama3.3' });
    expect(requireAccess(cfg, 'eval init')).toBeUndefined();
  });
});

describe('extractJson', () => {
  it('parses bare JSON, fenced JSON, and JSON wrapped in prose', () => {
    expect(extractJson('{"a":1}')).toEqual({ a: 1 });
    expect(extractJson('Here you go:\n```json\n{"a":[1,2]}\n```\nDone!')).toEqual({ a: [1, 2] });
    expect(extractJson('Sure! {"q":"has } brace in string"} trailing')).toEqual({
      q: 'has } brace in string',
    });
  });

  it('throws on non-JSON', () => {
    expect(() => extractJson('no json here')).toThrow(/no JSON/);
  });
});

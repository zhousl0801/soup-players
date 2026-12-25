import { readFileSync } from 'node:fs';
import { z } from 'zod';
import type { HostMode } from '../shared/contracts.js';
import type { StoryDefinition } from './content.js';

/** Read a secret from a *_FILE path (e.g. Docker secret /run/secrets/*) first, then fall back to direct env var. */
export function readSecretEnv(envName: string, fileEnvName: string): string | undefined {
  const filePath = process.env[fileEnvName]?.trim();
  if (filePath) {
    let raw: string;
    try {
      raw = readFileSync(filePath, 'utf8');
    } catch {
      throw new Error(`无法读取凭据文件 ${fileEnvName}`);
    }
    const value = raw.trim();
    if (!value) throw new Error(`凭据文件 ${fileEnvName} 为空`);
    return value;
  }
  const direct = process.env[envName]?.trim();
  return direct || undefined;
}

export interface HostAnswer {
  type: 'yes' | 'no' | 'both' | 'irrelevant' | 'unknown' | 'split' | 'premise';
  text: string;
}

export interface QuestionUnderstanding {
  subQuestions: string[];
  candidateFactIds: string[];
  polarity: 'affirmative' | 'negative' | 'unclear';
  compound: boolean;
  falsePremise: boolean;
  premises: string[];
  uncertainty: number;
}

export interface UnderstandRequest {
  questionId: string;
  question: string;
  story: Pick<StoryDefinition, 'storyId' | 'title' | 'noodle' | 'bankVersion' | 'schemaVersion' | 'promptVersion' | 'modelPolicyVersion'>;
  factOptions: Array<{ factId: string; type: string; statement: string; patterns: string[] }>;
  history: Array<{ questionId: string; question: string; answer: string }>;
  signal?: AbortSignal;
  consumeRetryBudget?: () => boolean;
}

export interface HostAdapter {
  understand(request: UnderstandRequest): Promise<QuestionUnderstanding>;
}

export class HostError extends Error {
  constructor(public readonly code: 'AI_UNAVAILABLE' | 'AI_TIMEOUT' | 'AI_BUDGET_EXCEEDED' | 'AI_INVALID_OUTPUT', message: string) {
    super(message);
  }
}

const understandingSchema = z.object({
  subQuestions: z.array(z.string().max(500)).max(8),
  candidateFactIds: z.array(z.string().max(100)).max(20),
  polarity: z.enum(['affirmative', 'negative', 'unclear']),
  compound: z.boolean(),
  falsePremise: z.boolean(),
  premises: z.array(z.string().max(300)).max(10),
  uncertainty: z.number().min(0).max(1),
}).strict();

/** Deterministic offline adapter used for development and explicit no-key fallback. */
export class RuleDemoHost implements HostAdapter {
  async understand(request: UnderstandRequest): Promise<QuestionUnderstanding> {
    const question = request.question.replace(/\s+/g, '');
    const marks = (question.match(/[？?]/g) || []).length;
    const compound = marks > 1 || /(以及|并且|同时).*(吗|呢|？|\?)/.test(question);
    const candidateFactIds = request.factOptions
      .filter((fact) => fact.patterns?.some((pattern) => question.includes(pattern)))
      .map((fact) => fact.factId);
    return {
      subQuestions: compound ? question.split(/[？?]/).filter(Boolean).slice(0, 8) : [request.question],
      candidateFactIds,
      polarity: /没有|没发生|没有发生|不是|并未|没有过|未曾|并无|不存在/.test(question) ? 'negative' : 'affirmative',
      compound,
      falsePremise: /中毒|餐厅里死亡|被人杀害/.test(question),
      premises: [],
      uncertainty: candidateFactIds.length ? 0.2 : 0.8,
    };
  }
}

const RETRY_DELAYS_MS = [250, 500] as const;
const RETRYABLE_STATUSES = new Set([502, 503, 504]);

function stripCodeFence(content: string): string {
  const trimmed = content.trim();
  const match = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return match ? match[1]!.trim() : trimmed;
}

async function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) throw signal.reason ?? new Error('aborted');
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new Error('aborted'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/** OpenAI-compatible structured understander. The deterministic adjudicator remains authoritative. */
export class OpenAICompatibleHost implements HostAdapter {
  constructor(
    private readonly config: { apiKey: string; baseURL: string; model: string; maxTokens: number },
  ) {}

  async understand(request: UnderstandRequest): Promise<QuestionUnderstanding> {
    const body = JSON.stringify({
      model: this.config.model,
      temperature: 0,
      max_tokens: this.config.maxTokens,
      response_format: { type: 'json_object' },
      messages: [
        {
          role: 'system',
          content: '你是问题理解器，不是主持人。只输出 JSON，不要回答海龟汤。字段：subQuestions string[], candidateFactIds string[], polarity("affirmative"|"negative"|"unclear"), compound boolean, falsePremise boolean, premises string[], uncertainty number(0..1)。candidateFactIds 只能从给定事实选项选择；不知道则为空。polarity 表示原始问题对候选事实的提问极性，不表示答案。不要增加事实，不要输出汤底。简洁思考并直接输出严格 JSON。',
        },
        {
          role: 'user',
          content: JSON.stringify({
            question: request.question,
            story: request.story,
            factOptions: request.factOptions.map(({ factId, type, statement }) => ({ factId, type, statement })),
            publicHistory: request.history,
          }),
        },
      ],
    });
    const tryConsumeRetry = (attempt: number): boolean => {
      if (attempt >= RETRY_DELAYS_MS.length) return false;
      return request.consumeRetryBudget ? request.consumeRetryBudget() : true;
    };

    let payload: { choices?: Array<{ message?: { content?: string } }> } | undefined;
    for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt += 1) {
      let response: Response;
      try {
        response = await fetch(`${this.config.baseURL.replace(/\/$/, '')}/chat/completions`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${this.config.apiKey}`,
          },
          body,
          signal: request.signal,
        });
      } catch (error) {
        const isAbort = Boolean(request.signal?.aborted) || (error instanceof Error && error.name === 'AbortError');
        if (isAbort || !tryConsumeRetry(attempt)) throw error;
        await sleepWithAbort(RETRY_DELAYS_MS[attempt]!, request.signal);
        continue;
      }
      if (!response.ok) {
        if (RETRYABLE_STATUSES.has(response.status) && tryConsumeRetry(attempt)) {
          await response.body?.cancel().catch(() => undefined);
          await sleepWithAbort(RETRY_DELAYS_MS[attempt]!, request.signal);
          continue;
        }
        throw new HostError('AI_UNAVAILABLE', `模型接口返回 ${response.status}`);
      }
      let rawText: string;
      try {
        rawText = await response.text();
      } catch (error) {
        const isAbort = Boolean(request.signal?.aborted) || (error instanceof Error && error.name === 'AbortError');
        if (isAbort || !tryConsumeRetry(attempt)) throw error;
        await sleepWithAbort(RETRY_DELAYS_MS[attempt]!, request.signal);
        continue;
      }
      try {
        payload = JSON.parse(rawText) as { choices?: Array<{ message?: { content?: string } }> };
      } catch {
        throw new HostError('AI_INVALID_OUTPUT', '模型返回的不是 JSON');
      }
      break;
    }
    if (!payload) throw new HostError('AI_UNAVAILABLE', '模型接口无响应');
    const content = payload.choices?.[0]?.message?.content;
    if (!content) throw new HostError('AI_INVALID_OUTPUT', '模型没有返回结构化内容');
    let parsed: unknown;
    try {
      parsed = JSON.parse(stripCodeFence(content));
    } catch {
      throw new HostError('AI_INVALID_OUTPUT', '模型返回的不是 JSON');
    }
    const validated = understandingSchema.safeParse(parsed);
    if (!validated.success) throw new HostError('AI_INVALID_OUTPUT', '模型理解结果不符合契约');
    return validated.data;
  }
}

/** Process-local concurrency and request budget. No automatic retry amplification. */
export class HostScheduler {
  private active = 0;
  private used = 0;
  private readonly waiters: Array<() => void> = [];
  private readonly controllers = new Set<AbortController>();
  private closed = false;

  constructor(
    public readonly adapter: HostAdapter,
    private readonly maxConcurrent = 2,
    private readonly totalRequests = 1000,
    private readonly timeoutMs = 12_000,
  ) {}

  private async acquire(): Promise<void> {
    if (this.active < this.maxConcurrent) {
      this.active += 1;
      return;
    }
    await new Promise<void>((resolve) => this.waiters.push(resolve));
    this.active += 1;
  }

  private release(): void {
    this.active -= 1;
    this.waiters.shift()?.();
  }

  async understand(request: UnderstandRequest): Promise<QuestionUnderstanding> {
    if (this.closed) throw new HostError('AI_UNAVAILABLE', '主持人正在关闭');
    if (this.used >= this.totalRequests) throw new HostError('AI_BUDGET_EXCEEDED', '主持人请求预算已用完');
    this.used += 1;
    await this.acquire();
    if (this.closed) {
      this.release();
      throw new HostError('AI_UNAVAILABLE', '主持人正在关闭');
    }
    const controller = new AbortController();
    this.controllers.add(controller);
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      return await this.adapter.understand({
        ...request,
        signal: controller.signal,
        consumeRetryBudget: () => {
          if (this.closed || this.used >= this.totalRequests) return false;
          this.used += 1;
          return true;
        },
      });
    } catch (error) {
      if (controller.signal.aborted) throw new HostError('AI_TIMEOUT', '主持人响应超时');
      if (error instanceof HostError) throw error;
      throw new HostError('AI_UNAVAILABLE', '主持人暂时不可用');
    } finally {
      clearTimeout(timer);
      this.controllers.delete(controller);
      this.release();
    }
  }

  close(): void {
    this.closed = true;
    for (const controller of this.controllers) controller.abort();
  }

  get remainingRequests(): number {
    return Math.max(0, this.totalRequests - this.used);
  }
}

export function createHostFromEnv(): { scheduler: HostScheduler; mode: HostMode } {
  const maxConcurrent = Number(process.env.AI_MAX_CONCURRENT ?? 2);
  const totalRequests = Number(process.env.AI_TOTAL_REQUEST_BUDGET ?? 1000);
  const timeoutMs = Number(process.env.AI_TIMEOUT_MS ?? 20_000);
  const apiKey = readSecretEnv('AI_API_KEY', 'AI_API_KEY_FILE');
  if (!apiKey) {
    return { scheduler: new HostScheduler(new RuleDemoHost(), maxConcurrent, totalRequests, timeoutMs), mode: 'demo' };
  }
  const adapter = new OpenAICompatibleHost({
    apiKey,
    baseURL: process.env.AI_BASE_URL ?? 'https://api.deepseek.com/v1',
    model: process.env.AI_MODEL ?? 'deepseek-flash',
    maxTokens: Number(process.env.AI_MAX_TOKENS ?? 2000),
  });
  return { scheduler: new HostScheduler(adapter, maxConcurrent, totalRequests, timeoutMs), mode: 'openai-compatible' };
}

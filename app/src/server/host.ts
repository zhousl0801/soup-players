import { z } from 'zod';
import type { HostMode } from '../shared/contracts.js';
import type { StoryDefinition } from './content.js';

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

/** OpenAI-compatible structured understander. The deterministic adjudicator remains authoritative. */
export class OpenAICompatibleHost implements HostAdapter {
  constructor(
    private readonly config: { apiKey: string; baseURL: string; model: string; maxTokens: number },
  ) {}

  async understand(request: UnderstandRequest): Promise<QuestionUnderstanding> {
    const response = await fetch(`${this.config.baseURL.replace(/\/$/, '')}/chat/completions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${this.config.apiKey}`,
      },
      body: JSON.stringify({
        model: this.config.model,
        temperature: 0,
        max_tokens: this.config.maxTokens,
        response_format: { type: 'json_object' },
        messages: [
          {
            role: 'system',
            content: '你是问题理解器，不是主持人。只输出 JSON，不要回答海龟汤。字段：subQuestions string[], candidateFactIds string[], polarity("affirmative"|"negative"|"unclear"), compound boolean, falsePremise boolean, premises string[], uncertainty number(0..1)。candidateFactIds 只能从给定事实选项选择；不知道则为空。polarity 表示原始问题对候选事实的提问极性，不表示答案。不要增加事实，不要输出汤底。',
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
      }),
      signal: request.signal,
    });
    if (!response.ok) throw new HostError('AI_UNAVAILABLE', `模型接口返回 ${response.status}`);
    const payload = await response.json() as { choices?: Array<{ message?: { content?: string } }> };
    const content = payload.choices?.[0]?.message?.content;
    if (!content) throw new HostError('AI_INVALID_OUTPUT', '模型没有返回结构化内容');
    let parsed: unknown;
    try {
      parsed = JSON.parse(content);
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
      return await this.adapter.understand({ ...request, signal: controller.signal });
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
  const timeoutMs = Number(process.env.AI_TIMEOUT_MS ?? 12_000);
  const apiKey = process.env.AI_API_KEY;
  if (!apiKey) {
    return { scheduler: new HostScheduler(new RuleDemoHost(), maxConcurrent, totalRequests, timeoutMs), mode: 'demo' };
  }
  const adapter = new OpenAICompatibleHost({
    apiKey,
    baseURL: process.env.AI_BASE_URL ?? 'https://api.openai.com/v1',
    model: process.env.AI_MODEL ?? 'gpt-4o-mini',
    maxTokens: Number(process.env.AI_MAX_TOKENS ?? 300),
  });
  return { scheduler: new HostScheduler(adapter, maxConcurrent, totalRequests, timeoutMs), mode: 'openai-compatible' };
}

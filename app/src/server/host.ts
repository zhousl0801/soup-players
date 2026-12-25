import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { HINT_FOCUS_OPTIONS, type AnswerType, type FinalDraft, type HintFocus, type HostMode, type RubricMatchStatus } from '../shared/contracts.js';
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
  type: AnswerType;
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
  directAnswer?: AnswerType;
}

export interface UnderstandRequest {
  questionId: string;
  question: string;
  story: Pick<StoryDefinition, 'storyId' | 'title' | 'noodle' | 'bankVersion' | 'schemaVersion' | 'promptVersion' | 'modelPolicyVersion'>;
  factOptions: Array<{ factId: string; type: string; statement: string; patterns: string[] }>;
  history: Array<{ questionId: string; question: string; answer: string }>;
  truth?: string;
  reviewMode?: boolean;
  signal?: AbortSignal;
  consumeRetryBudget?: () => boolean;
}

export interface EvaluateSubmissionsRequest {
  story: Pick<StoryDefinition, 'storyId' | 'title' | 'noodle' | 'answer'>;
  rubric: Array<{ id: string; kind: 'fact' | 'causal'; core: boolean; reverse: boolean; weight: number; keys: string[]; label: string }>;
  submissions: Array<{ playerId: string; draft: FinalDraft }>;
  signal?: AbortSignal;
  consumeRetryBudget?: () => boolean;
}

export interface SemanticEvaluation {
  matchedIds: string[];
  itemStatuses?: Record<string, RubricMatchStatus>;
  contradictionPenalty?: 0 | 5 | 15;
  contradictionNote?: string;
  feedback?: string;
}

export interface HintGenerationRequest {
  level: 1 | 2 | 3;
  focus: HintFocus;
  story: Pick<StoryDefinition, 'storyId' | 'title' | 'noodle' | 'answer'>;
  factOptions: Array<{ factId: string; type: string; statement: string; covered: boolean }>;
  rubric: Array<{ id: string; kind: 'fact' | 'causal'; core: boolean; reverse: boolean; label: string }>;
  publicHistory: Array<{ questionId: string; number: number; question: string; answer: string; answerType: AnswerType }>;
  previousHints: Array<{ level: 1 | 2 | 3; text: string; focusLabel?: string }>;
  fallbackHint: string;
  signal?: AbortSignal;
  consumeRetryBudget?: () => boolean;
}

export interface GeneratedHint {
  text: string;
  focusLabel?: string;
  refQuestionId?: string;
  refQuestionNumber?: number;
  source: 'ai' | 'fallback';
}

export interface HostAdapter {
  understand(request: UnderstandRequest): Promise<QuestionUnderstanding>;
  evaluateSubmissions?(request: EvaluateSubmissionsRequest): Promise<Record<string, SemanticEvaluation>>;
  generateHint?(request: HintGenerationRequest): Promise<GeneratedHint>;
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
  directAnswer: z.enum(['yes', 'no', 'both', 'irrelevant', 'unknown', 'split', 'premise']).optional(),
}).strict();

const evaluationResponseSchema = z.object({
  evaluations: z.array(z.object({
    playerId: z.string().min(1).max(100),
    matchedIds: z.array(z.string().max(100)).max(50).optional(),
    itemGrades: z.array(z.object({
      id: z.string().min(1).max(100),
      status: z.enum(['full', 'partial', 'miss']),
    }).strict()).max(50).optional(),
    contradictionPenalty: z.union([z.literal(0), z.literal(5), z.literal(15)]).optional(),
    contradictionNote: z.string().max(80).nullable().optional(),
    feedback: z.string().max(200).optional(),
  }).strict()).max(16),
}).strict();

const hintResponseSchema = z.object({
  text: z.string().min(6).max(160),
  focusLabel: z.string().max(20).optional(),
  refQuestionNumber: z.number().int().positive().nullable().optional(),
}).strict();

function compactAlphaNum(value: string): string {
  return value.replace(/[^\p{L}\p{N}]+/gu, '');
}

function containsLongTruthExcerpt(hintText: string, truth: string): boolean {
  const cleanHint = compactAlphaNum(hintText);
  const cleanTruth = compactAlphaNum(truth);
  const windowSize = 18;
  if (cleanHint.length < windowSize || cleanTruth.length < windowSize) return false;
  for (let i = 0; i <= cleanHint.length - windowSize; i += 1) {
    if (cleanTruth.includes(cleanHint.slice(i, i + windowSize))) return true;
  }
  return false;
}

function hintFocusName(focus: HintFocus): string {
  return HINT_FOCUS_OPTIONS.find((item) => item.id === focus)?.label ?? '主理人判断';
}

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

/** OpenAI-compatible structured adjudicator and semantic scorer. */
export class OpenAICompatibleHost implements HostAdapter {
  constructor(
    private readonly config: { apiKey: string; baseURL: string; model: string; maxTokens: number },
  ) {}

  private async requestJsonCompletion(
    messages: Array<{ role: 'system' | 'user'; content: string }>,
    options: { signal?: AbortSignal; consumeRetryBudget?: () => boolean; maxTokens?: number },
  ): Promise<unknown> {
    const body = JSON.stringify({
      model: this.config.model,
      temperature: 0,
      max_tokens: options.maxTokens ?? this.config.maxTokens,
      response_format: { type: 'json_object' },
      messages,
    });
    const tryConsumeRetry = (attempt: number): boolean => {
      if (attempt >= RETRY_DELAYS_MS.length) return false;
      return options.consumeRetryBudget ? options.consumeRetryBudget() : true;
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
          signal: options.signal,
        });
      } catch (error) {
        const isAbort = Boolean(options.signal?.aborted) || (error instanceof Error && error.name === 'AbortError');
        if (isAbort || !tryConsumeRetry(attempt)) throw error;
        await sleepWithAbort(RETRY_DELAYS_MS[attempt]!, options.signal);
        continue;
      }
      if (!response.ok) {
        if (RETRYABLE_STATUSES.has(response.status) && tryConsumeRetry(attempt)) {
          await response.body?.cancel().catch(() => undefined);
          await sleepWithAbort(RETRY_DELAYS_MS[attempt]!, options.signal);
          continue;
        }
        throw new HostError('AI_UNAVAILABLE', `模型接口返回 ${response.status}`);
      }
      let rawText: string;
      try {
        rawText = await response.text();
      } catch (error) {
        const isAbort = Boolean(options.signal?.aborted) || (error instanceof Error && error.name === 'AbortError');
        if (isAbort || !tryConsumeRetry(attempt)) throw error;
        await sleepWithAbort(RETRY_DELAYS_MS[attempt]!, options.signal);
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
    try {
      return JSON.parse(stripCodeFence(content));
    } catch {
      throw new HostError('AI_INVALID_OUTPUT', '模型返回的不是 JSON');
    }
  }

  async understand(request: UnderstandRequest): Promise<QuestionUnderstanding> {
    const userPayload = {
      question: request.question,
      story: request.story,
      ...(request.truth ? { storyTruth: request.truth } : {}),
      ...(request.reviewMode ? { reviewMode: true } : {}),
      factOptions: request.factOptions.map(({ factId, type, statement }) => ({ factId, type, statement })),
      publicHistory: request.history,
    };
    const parsed = await this.requestJsonCompletion(
      [
        {
          role: 'system',
          content: [
            '你是严守保密底线的海龟汤裁决器，严禁输出自由文本或剧透真相，只输出严格 JSON。',
            '字段：directAnswer("yes"|"no"|"both"|"irrelevant"|"unknown"|"split"|"premise"), subQuestions string[], candidateFactIds string[], polarity("affirmative"|"negative"|"unclear"), compound boolean, falsePremise boolean, premises string[], uncertainty number(0..1)。',
            '裁决规则：',
            '1. directAnswer 必须依据 storyTruth、story.noodle 与 publicHistory 给出最准确的是非枚举，且直接对应玩家问句本身的是/否答案（系统不会对 directAnswer 再做极性翻转）。',
            '2. 单一明确的是非问句（即使涉及多个事实或使用同义词，如“他们是不是吃了亲人的骨灰？”“床上那位真是我室友吗？”“四个朋友都是人吗？”“这个故事里有灵异现象吗？”）不是复合问题，compound 必须为 false，必须直接判 yes/no/both/irrelevant，严禁返回 split！',
            '3. 只有玩家在同一句话里塞入 2 个以上彼此独立且需要分别回答（尤其答案可能冲突）的问题时，才返回 split（compound: true）。',
            '4. 只有提问明确包含与 storyTruth 直接矛盾的错误前提（如没人中毒却问“是谁下毒”）时，才返回 premise（falsePremise: true）；切勿将合理的猜想提问判为 premise。',
            '5. 若 storyTruth 明显可以推出肯定或否定结论（例如未涉及超自然即 no，明确写了自杀即 yes），直接回答 yes 或 no；与真相主线无关的细节回答 irrelevant；确属 storyTruth 未设定且无法推断的才回答 unknown。',
            '6. 当 reviewMode 为 true 时，正在复核玩家质疑的回答，请从头仔细核对 storyTruth、story.noodle 与原问题，不要盲从旧结论。',
            '7. candidateFactIds 仅从给定 factOptions 中选择与本题最相关的事实 ID（可 0 到多个，用于进度里程碑统计），严禁编造 factId。',
            '8. 严禁泄露真相、不要增加未设定事实、不要输出多余字段。简洁思考并直接输出严格 JSON。',
          ].join('\n'),
        },
        {
          role: 'user',
          content: JSON.stringify(userPayload),
        },
      ],
      request,
    );
    const validated = understandingSchema.safeParse(parsed);
    if (!validated.success) throw new HostError('AI_INVALID_OUTPUT', '模型理解结果不符合契约');
    return validated.data;
  }

  async evaluateSubmissions(request: EvaluateSubmissionsRequest): Promise<Record<string, SemanticEvaluation>> {
    if (!request.submissions.length) return {};
    const parsed = await this.requestJsonCompletion(
      [
        {
          role: 'system',
          content: [
            '你是严谨公允、擅长局后复盘的海龟汤评分裁判。只输出严格 JSON，不要输出额外解释或 Markdown。',
            '返回格式：{ "evaluations": [{ "playerId": string, "itemGrades": [{ "id": string, "status": "full"|"partial"|"miss" }], "contradictionPenalty": 0|5|15, "contradictionNote"?: string|null, "feedback": string }] }。',
            '评分规则：',
            '1. 对每一位玩家，依据 story.noodle、story.answer 和 rubric（id/kind/label/keys），按语义理解逐项评定三档状态：',
            '   - "full"：准确还原了该要点的核心语义（同义改写或等价表述算 full，如“船只失事”等价于“海难”，“误食同伴的肉”等价于“人肉”）。',
            '   - "partial"：方向沾边或只答出一半细节/表述较模糊，但明显朝向正确答案。',
            '   - "miss"：未提及、仅复述汤面表面信息，或写出否定/相反事实（如“并未吃过人肉”“不是自杀”绝不能算 full 或 partial）。',
            '2. itemGrades 中的 id 必须严格来自给定 rubric[].id。',
            '3. 反押宝/错答检查 contradictionPenalty：',
            '   - 0：整体推理逻辑一致，无明显与真相冲突的脑补。',
            '   - 5：夹带次要的跑偏脑补，但不影响主线方向。',
            '   - 15：明显自相矛盾、罗列多个平行猜想押宝，或核心人物/死因/手法张冠李戴。',
            '   - 若 contradictionPenalty > 0，用 contradictionNote（≤ 32 字）点出哪处跑偏或押宝；为 0 时填 null。',
            '4. feedback 用 1 句自然像真人复盘的中文点评（≤ 48 字），肯定抓准的亮点并指出差在哪一步。',
          ].join('\n'),
        },
        {
          role: 'user',
          content: JSON.stringify({
            story: request.story,
            rubric: request.rubric.map(({ id, kind, core, reverse, weight, label, keys }) => ({ id, kind, core, reverse, weight, label, keys })),
            submissions: request.submissions.map(({ playerId, draft }) => ({
              playerId,
              answer: {
                event: draft.event,
                people: draft.people,
                motive: draft.motive,
                twist: draft.twist,
              },
            })),
          }),
        },
      ],
      {
        signal: request.signal,
        consumeRetryBudget: request.consumeRetryBudget,
        maxTokens: Math.max(this.config.maxTokens, 1200),
      },
    );
    const validated = evaluationResponseSchema.safeParse(parsed);
    if (!validated.success) throw new HostError('AI_INVALID_OUTPUT', '模型评分结果不符合契约');
    const allowedPlayerIds = new Set(request.submissions.map((item) => item.playerId));
    const allowedRubricIds = new Set(request.rubric.map((item) => item.id));
    const result: Record<string, SemanticEvaluation> = {};
    for (const entry of validated.data.evaluations) {
      if (!allowedPlayerIds.has(entry.playerId)) continue;
      const itemStatuses: Record<string, RubricMatchStatus> = {};
      const hasItemGrades = Boolean(entry.itemGrades?.length);
      if (entry.itemGrades?.length) {
        for (const grade of entry.itemGrades) {
          if (allowedRubricIds.has(grade.id)) {
            itemStatuses[grade.id] = grade.status;
          }
        }
      } else if (entry.matchedIds?.length) {
        for (const id of entry.matchedIds) {
          if (allowedRubricIds.has(id)) itemStatuses[id] = 'full';
        }
      }
      const matchedIds = Object.entries(itemStatuses)
        .filter(([, status]) => status === 'full')
        .map(([id]) => id);
      const contradictionPenalty = entry.contradictionPenalty ?? 0;
      const contradictionNote = contradictionPenalty > 0 && typeof entry.contradictionNote === 'string' && entry.contradictionNote.trim()
        ? entry.contradictionNote.trim().slice(0, 60)
        : undefined;
      const feedback = entry.feedback?.trim().slice(0, 80);
      result[entry.playerId] = {
        matchedIds,
        ...(hasItemGrades && Object.keys(itemStatuses).length > 0 ? { itemStatuses } : {}),
        ...(contradictionPenalty > 0 ? { contradictionPenalty } : {}),
        ...(contradictionNote ? { contradictionNote } : {}),
        ...(feedback ? { feedback } : {}),
      };
    }
    return result;
  }

  async generateHint(request: HintGenerationRequest): Promise<GeneratedHint> {
    const levelDirective = request.level === 1
      ? '当前为 L1（盲区指路）：只指出玩家在 publicHistory 中尚未触及的一个关键视角或提问方向；严禁泄露真相中的具体身份、物品真相、作案手法或核心反转。'
      : request.level === 2
        ? '当前为 L2（复盘串联）：优先从 publicHistory 中找出 1 条已被问出、却被忽视或值得换角度深挖的问答（填写其 number 到 refQuestionNumber），指出它背后值得追问的联系或误区；若 publicHistory 较少，则给出中度聚焦方向。仍严禁直接揭晓因果结论或反转答案。'
        : '当前为 L3（临门一脚）：针对尚未还原的核心因果或关键反转，把思考范围收窄到玩家再问 1–2 个是非问题就能推破真相的程度；可以明确点出最关键的追问切口，但绝不能直接说出结局或复述汤底原文。';
    const focusDirective = request.focus === 'auto'
      ? '玩家未指定焦点，请综合已覆盖事实与未覆盖要点自行判断当前最有价值的切入点。'
      : `玩家希望优先聚焦于「${hintFocusName(request.focus)}」方向；若该方向已基本问透，请一句话顺带提醒并引导转向当前最关键的未解盲区。`;
    const parsed = await this.requestJsonCompletion(
      [
        {
          role: 'system',
          content: [
            '你是经验老到的海龟汤主理人，正在应玩家请求给出一条精炼、克制、不剧透汤底的点拨。只输出严格 JSON，不要 Markdown 或多余字段。',
            '返回格式：{ "text": string, "focusLabel"?: string, "refQuestionNumber"?: number | null }。',
            '规则：',
            `1. ${levelDirective}`,
            `2. ${focusDirective}`,
            '3. 仔细核对 publicHistory 和 factOptions(covered=true)，绝对不要提示玩家早已问出来的事实，也绝不要重复 previousHints 的方向。',
            '4. text 控制在 15–80 个中文字符，语气自然沉稳，直接给出可执行的思考或提问切口；禁止说“你们很接近了”“加油”等空话，严禁照抄 story.answer 原句。',
            '5. focusLabel 为 2–6 字短标签（例如“时间跨度”“人物身份”“物品用途”）。',
            '6. refQuestionNumber 仅在你明确引用 publicHistory 中某条已有问答时填写对应的数字编号，否则填 null。',
          ].join('\n'),
        },
        {
          role: 'user',
          content: JSON.stringify({
            level: request.level,
            focus: request.focus,
            story: request.story,
            factOptions: request.factOptions,
            rubric: request.rubric,
            publicHistory: request.publicHistory.map(({ number, question, answer, answerType }) => ({
              number,
              question,
              answer,
              answerType,
            })),
            previousHints: request.previousHints,
          }),
        },
      ],
      {
        signal: request.signal,
        consumeRetryBudget: request.consumeRetryBudget,
        maxTokens: Math.max(this.config.maxTokens, 1000),
      },
    );
    const validated = hintResponseSchema.safeParse(parsed);
    if (!validated.success) throw new HostError('AI_INVALID_OUTPUT', '模型提示结果不符合契约');
    const text = validated.data.text.trim().replace(/\s+/g, ' ').slice(0, 100);
    if (text.length < 8) throw new HostError('AI_INVALID_OUTPUT', '模型提示过短');
    const previousSet = new Set(request.previousHints.map((item) => item.text.trim().replace(/\s+/g, ' ')));
    if (previousSet.has(text)) throw new HostError('AI_INVALID_OUTPUT', '模型提示与历史提示重复');
    if (containsLongTruthExcerpt(text, request.story.answer)) {
      throw new HostError('AI_INVALID_OUTPUT', '模型提示涉嫌直接泄露汤底');
    }
    const focusLabel = validated.data.focusLabel?.trim().slice(0, 10) || undefined;
    const matchedRef = typeof validated.data.refQuestionNumber === 'number'
      ? request.publicHistory.find((item) => item.number === validated.data.refQuestionNumber)
      : undefined;
    return {
      text,
      ...(focusLabel ? { focusLabel } : {}),
      ...(matchedRef ? { refQuestionId: matchedRef.questionId, refQuestionNumber: matchedRef.number } : {}),
      source: 'ai',
    };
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

  private async acquire(deadlineAt?: number): Promise<void> {
    if (this.active < this.maxConcurrent) {
      this.active += 1;
      return;
    }
    if (deadlineAt !== undefined && deadlineAt <= Date.now()) {
      throw new HostError('AI_TIMEOUT', '主持人响应超时');
    }
    await new Promise<void>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const waiter = () => {
        if (timer) clearTimeout(timer);
        resolve();
      };
      if (deadlineAt !== undefined) {
        const remaining = Math.max(0, deadlineAt - Date.now());
        timer = setTimeout(() => {
          const index = this.waiters.indexOf(waiter);
          if (index >= 0) this.waiters.splice(index, 1);
          reject(new HostError('AI_TIMEOUT', '主持人响应超时'));
        }, remaining);
      }
      this.waiters.push(waiter);
    });
    this.active += 1;
  }

  private release(): void {
    this.active -= 1;
    this.waiters.shift()?.();
  }

  private async runWithBudget<T>(
    timeoutMs: number,
    execute: (context: { signal: AbortSignal; consumeRetryBudget: () => boolean }) => Promise<T>,
  ): Promise<T> {
    if (this.closed) throw new HostError('AI_UNAVAILABLE', '主持人正在关闭');
    if (this.used >= this.totalRequests) throw new HostError('AI_BUDGET_EXCEEDED', '主持人请求预算已用完');
    const deadlineAt = Date.now() + timeoutMs;
    await this.acquire(deadlineAt);
    if (this.closed) {
      this.release();
      throw new HostError('AI_UNAVAILABLE', '主持人正在关闭');
    }
    if (this.used >= this.totalRequests) {
      this.release();
      throw new HostError('AI_BUDGET_EXCEEDED', '主持人请求预算已用完');
    }
    const remainingMs = deadlineAt - Date.now();
    if (remainingMs <= 0) {
      this.release();
      throw new HostError('AI_TIMEOUT', '主持人响应超时');
    }
    this.used += 1;
    const controller = new AbortController();
    this.controllers.add(controller);
    const timer = setTimeout(() => controller.abort(), remainingMs);
    try {
      return await execute({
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

  async understand(request: UnderstandRequest): Promise<QuestionUnderstanding> {
    return this.runWithBudget(this.timeoutMs, (context) =>
      this.adapter.understand({ ...request, ...context }),
    );
  }

  async evaluateSubmissions(request: EvaluateSubmissionsRequest): Promise<Record<string, SemanticEvaluation> | null> {
    const fn = this.adapter.evaluateSubmissions;
    if (!fn) return null;
    const timeoutMs = Math.min(this.timeoutMs, 8_000);
    return this.runWithBudget(timeoutMs, (context) =>
      fn.call(this.adapter, { ...request, ...context }),
    );
  }

  async generateHint(request: HintGenerationRequest): Promise<GeneratedHint | null> {
    const fn = this.adapter.generateHint;
    if (!fn) return null;
    const timeoutMs = Math.min(this.timeoutMs, 15_000);
    return this.runWithBudget(timeoutMs, (context) =>
      fn.call(this.adapter, { ...request, ...context }),
    );
  }

  close(): void {
    this.closed = true;
    while (this.waiters.length) this.waiters.shift()?.();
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

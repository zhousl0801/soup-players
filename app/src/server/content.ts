import type { PublicStory } from '../shared/contracts.js';
import { DARK_STORIES } from './story-bank-dark.js';

export interface RubricDefinition {
  id: string;
  kind: 'fact' | 'causal';
  core: boolean;
  reverse: boolean;
  weight: number;
  keys: string[];
}

export interface FactDefinition {
  factId: string;
  type: '人物' | '时间' | '地点' | '动机' | '手法' | '其他' | '因果';
  statement: string;
  answer: 'yes' | 'no' | 'both' | 'irrelevant';
  patterns: string[];
}

export interface MilestoneDefinition {
  milestoneId: 'M1' | 'M2' | 'M3';
  requiredFactIds: string[];
  guide: string;
}

export interface StoryDefinition extends PublicStory {
  answer: string;
  path: string[];
  intro: string;
  facts: FactDefinition[];
  milestones: MilestoneDefinition[];
  manualHints: [string, string, string];
  rubric: RubricDefinition[];
  rubricVersion: string;
  schemaVersion: string;
  promptVersion: string;
  modelPolicyVersion: string;
}

export const STORIES: StoryDefinition[] = [
  {
    storyId: 'ST-SEA',
    title: '餐厅里的海龟汤',
    theme: '悬疑',
    difficulty: '进阶',
    noodle: '男子走进一家餐厅，点了一碗海龟汤，喝了一口之后便离开了餐厅。之后不久，他死了。',
    answer: '多年前男子与同伴流落海上，同伴受伤濒死，割下自己的肉喂给他，谎称那是海龟肉。获救后他一直以为当年吃的是海龟肉。多年后他在餐厅喝到真正的海龟汤，味道与记忆不同，他这才意识到当年吃下去的是同伴的肉。愧疚与自责之下，他结束了自己的生命。',
    path: [
      '故事里的“之后”间隔了很多年，并非当天发生。',
      '多年前的海难中，同伴曾割肉喂他。',
      '真正的汤让味道差异显现，他由此意识到当年的真相。',
    ],
    intro: '有些味道，一旦重新尝到，就再也无法假装忘记。',
    bankVersion: 'bank-2026.12',
    rubricVersion: 'rubric-1.0',
    schemaVersion: 'schema-1.0',
    promptVersion: 'prompt-0.9',
    modelPolicyVersion: 'policy-1.0',
    facts: [
      { factId: 'ST-SEA.f01', type: '时间', statement: '过去曾发生海难', answer: 'yes', patterns: ['海难', '海上', '多年前', '以前'] },
      { factId: 'ST-SEA.f02', type: '时间', statement: '死亡发生在喝汤当天', answer: 'no', patterns: ['当天', '立刻'] },
      { factId: 'ST-SEA.f03', type: '人物', statement: '关键人物包括过去的同伴', answer: 'yes', patterns: ['同伴', '队友'] },
      { factId: 'ST-SEA.f04', type: '其他', statement: '天气与核心事实无关', answer: 'irrelevant', patterns: ['天气', '星期', '颜色', '衣服'] },
      { factId: 'ST-SEA.f05', type: '手法', statement: '两次汤的味道存在关键差异', answer: 'yes', patterns: ['味道', '口味'] },
    ],
    milestones: [
      { milestoneId: 'M1', requiredFactIds: ['ST-SEA.f01'], guide: '先确认“之后”隔着多长时间。' },
      { milestoneId: 'M2', requiredFactIds: ['ST-SEA.f01', 'ST-SEA.f03'], guide: '把过去的人物关系与这次用餐的经历分开提问。' },
      { milestoneId: 'M3', requiredFactIds: ['ST-SEA.f03', 'ST-SEA.f05'], guide: '比较两次味道是否相同，再追问差异来源。' },
    ],
    manualHints: ['先确认“之后”隔着多长时间。', '把过去的人物关系与这次用餐的经历分开提问。', '比较两次味道是否相同，再追问差异来源。'],
    rubric: [
      { id: 'F1', kind: 'fact', core: false, reverse: false, weight: 15, keys: ['海难', '海上'] },
      { id: 'F2', kind: 'fact', core: false, reverse: false, weight: 15, keys: ['同伴', '队友'] },
      { id: 'C1', kind: 'causal', core: true, reverse: false, weight: 35, keys: ['愧疚', '自责'] },
      { id: 'R1', kind: 'causal', core: true, reverse: true, weight: 20, keys: ['人肉', '同伴的肉'] },
      { id: 'F3', kind: 'fact', core: false, reverse: false, weight: 15, keys: ['味道不一样', '味道不同', '味道与记忆不同'] },
    ],
  },
  {
    storyId: 'ST-LAMP',
    title: '巷口的旧台灯',
    theme: '温情',
    difficulty: '新手',
    noodle: '女孩每天路过巷口，总会多看那盏旧台灯一眼。某天台灯灭了，她却笑了。',
    answer: '女孩小时候怕黑，奶奶每天都会在巷口点亮旧台灯等她回家。奶奶多年前因病去世后，女孩一直留着这盏灯寄托思念，并未发生任何灵异事件。那天台灯熄灭，是因为她决定搬去和年幼同样怕黑的表妹同住，并把台灯送给了表妹。她笑着离开，因为奶奶留下的等待与陪伴有了新的归处。',
    path: ['旧台灯曾是奶奶等待女孩的信号。', '台灯熄灭不代表失去，而是被送给了新的孩子。', '女孩从被等待的人变成了等待别人的人。'],
    intro: '有些灯熄灭了，只是因为它要去照亮另一个人。',
    bankVersion: 'bank-2026.12',
    rubricVersion: 'rubric-1.0',
    schemaVersion: 'schema-1.0',
    promptVersion: 'prompt-0.9',
    modelPolicyVersion: 'policy-1.0',
    facts: [
      { factId: 'ST-LAMP.f01', type: '人物', statement: '奶奶与旧台灯有关', answer: 'yes', patterns: ['奶奶', '外婆'] },
      { factId: 'ST-LAMP.f02', type: '动机', statement: '怕黑是台灯的重要背景', answer: 'yes', patterns: ['怕黑', '黑暗'] },
      { factId: 'ST-LAMP.f03', type: '因果', statement: '台灯被送给了另一个孩子', answer: 'yes', patterns: ['表妹', '送给', '另一个孩子'] },
    ],
    milestones: [
      { milestoneId: 'M1', requiredFactIds: ['ST-LAMP.f01'], guide: '先问旧台灯曾经属于谁。' },
      { milestoneId: 'M2', requiredFactIds: ['ST-LAMP.f01', 'ST-LAMP.f02'], guide: '把台灯与人物曾经的需要联系起来。' },
      { milestoneId: 'M3', requiredFactIds: ['ST-LAMP.f03'], guide: '灯熄灭不一定是失去，也可以问它去了哪里。' },
    ],
    manualHints: ['先问旧台灯曾经属于谁。', '把台灯与人物曾经的需要联系起来。', '灯熄灭不一定是失去，也可以问它去了哪里。'],
    rubric: [
      { id: 'F1', kind: 'fact', core: false, reverse: false, weight: 20, keys: ['奶奶', '外婆'] },
      { id: 'F2', kind: 'fact', core: false, reverse: false, weight: 20, keys: ['怕黑', '黑暗'] },
      { id: 'C1', kind: 'causal', core: true, reverse: false, weight: 30, keys: ['送给', '表妹'] },
      { id: 'R1', kind: 'causal', core: true, reverse: true, weight: 30, keys: ['等待', '陪伴', '新的归处'] },
    ],
  },
  {
    storyId: 'ST-BALL',
    title: '消失的橡皮球',
    theme: '搞笑',
    difficulty: '新手',
    noodle: '男孩的橡皮球滚进巷子，再也没有滚出来。第二天他却一点也不难过。',
    answer: '男孩玩的是一颗弹性极佳、平时会自己弹回脚边的橡皮球，没有超自然力量。那天球滚进巷子却没再滚出来，其实是被邻居家的小狗半路叼走当成新玩具。第二天男孩找到小狗并顺利拿回了球，邻居还答应每天带小狗陪他一起玩。他不仅交到了毛茸茸的新朋友，还开心得一点也不难过。',
    path: ['球并没有真正丢失，而是被小狗叼走。', '男孩第二天找到了球和小狗。', '他获得了一起玩耍的新伙伴，所以不难过。'],
    intro: '有时候，失踪的玩具只是去认识新朋友了。',
    bankVersion: 'bank-2026.12',
    rubricVersion: 'rubric-1.0',
    schemaVersion: 'schema-1.0',
    promptVersion: 'prompt-0.9',
    modelPolicyVersion: 'policy-1.0',
    facts: [
      { factId: 'ST-BALL.f01', type: '人物', statement: '小狗与球的失踪有关', answer: 'yes', patterns: ['小狗', '狗'] },
      { factId: 'ST-BALL.f02', type: '手法', statement: '球第二天被找到了', answer: 'yes', patterns: ['找到', '拿回', '第二天'] },
      { factId: 'ST-BALL.f03', type: '因果', statement: '男孩获得了新的玩伴', answer: 'yes', patterns: ['朋友', '伙伴', '不难过'] },
    ],
    milestones: [
      { milestoneId: 'M1', requiredFactIds: ['ST-BALL.f01'], guide: '先问巷子里还有谁接触过球。' },
      { milestoneId: 'M2', requiredFactIds: ['ST-BALL.f01', 'ST-BALL.f02'], guide: '球没有滚出来，不等于第二天还没有被找到。' },
      { milestoneId: 'M3', requiredFactIds: ['ST-BALL.f03'], guide: '除了球本身，也可以问男孩第二天得到了什么。' },
    ],
    manualHints: ['先问巷子里还有谁接触过球。', '球没有滚出来，不等于第二天还没有被找到。', '除了球本身，也可以问男孩第二天得到了什么。'],
    rubric: [
      { id: 'F1', kind: 'fact', core: false, reverse: false, weight: 25, keys: ['小狗', '邻居家的小狗', '狗叼'] },
      { id: 'F2', kind: 'fact', core: false, reverse: false, weight: 25, keys: ['拿回', '找到', '找回'] },
      { id: 'C1', kind: 'causal', core: true, reverse: false, weight: 25, keys: ['新朋友', '伙伴', '玩伴'] },
      { id: 'R1', kind: 'causal', core: true, reverse: true, weight: 25, keys: ['开心', '多了个玩伴', '新的玩伴', '所以不难过', '都不难过'] },
    ],
  },
  ...DARK_STORIES,
];

export function validateStories(stories: StoryDefinition[]): void {
  const storyIds = new Set<string>();
  const titles = new Set<string>();
  const globalFactIds = new Set<string>();
  for (const story of stories) {
    if (storyIds.has(story.storyId) || titles.has(story.title)) throw new Error(`INVALID_CONTENT:${story.storyId}:duplicate-story`);
    storyIds.add(story.storyId);
    titles.add(story.title);
    const factIds = new Set<string>();
    if (story.manualHints.length !== 3 || story.milestones.length !== 3) {
      throw new Error(`INVALID_CONTENT:${story.storyId}:hints`);
    }
    if (new Set(story.milestones.map((milestone) => milestone.milestoneId)).size !== 3) {
      throw new Error(`INVALID_CONTENT:${story.storyId}:milestone`);
    }
    if (!story.facts.length || !story.answer || story.path.length !== 3 || !story.intro) {
      throw new Error(`INVALID_CONTENT:${story.storyId}:structure`);
    }
    for (const fact of story.facts) {
      if (
        factIds.has(fact.factId)
        || globalFactIds.has(fact.factId)
        || !fact.factId.startsWith(`${story.storyId}.`)
        || !fact.patterns.length
        || fact.patterns.some((pattern) => !pattern.trim())
      ) throw new Error(`INVALID_CONTENT:${story.storyId}:fact`);
      factIds.add(fact.factId);
      globalFactIds.add(fact.factId);
    }
    for (const milestone of story.milestones) {
      if (!milestone.requiredFactIds.length || milestone.requiredFactIds.some((id) => !factIds.has(id))) {
        throw new Error(`INVALID_CONTENT:${story.storyId}:milestone`);
      }
    }
    if (
      !story.rubric.length
      || story.rubric.reduce((sum, item) => sum + item.weight, 0) !== 100
      || story.rubric.some((item) => !item.keys.length || item.keys.some((key) => !key.trim()))
      || !story.rubric.some((item) => item.kind === 'causal' && item.core)
      || !story.rubric.some((item) => item.reverse)
    ) throw new Error(`INVALID_CONTENT:${story.storyId}:rubric`);
  }
}

validateStories(STORIES);

export function publicStory(story: StoryDefinition): PublicStory {
  return {
    storyId: story.storyId,
    title: story.title,
    theme: story.theme,
    difficulty: story.difficulty,
    noodle: story.noodle,
    bankVersion: story.bankVersion,
  };
}

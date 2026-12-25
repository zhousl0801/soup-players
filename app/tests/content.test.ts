import assert from 'node:assert/strict';
import test from 'node:test';
import { adjudicate } from '../src/server/ai/adjudicator';
import { publicStory, STORIES, validateStories } from '../src/server/content';
import { CONTENT_SOURCES } from '../src/server/content-sources';
import { RuleDemoHost } from '../src/server/host';
import { scoreSubmission } from '../src/server/scoring';
import { DARK_STORIES } from '../src/server/story-bank-dark';

const requiredNewStories = [
  'ST-COUNT', 'ST-PHONE', 'ST-PAINTING', 'ST-WINDOW-RAIN', 'ST-MOUNTAIN', 'ST-KNOCK',
  'ST-FIFTH', 'ST-APPLE', 'ST-PEEPHOLE-BLACK', 'ST-RED-EYE', 'ST-OLD-CLOTHES',
  'ST-ASH-POWDER', 'ST-EXECUTIONER-MASK', 'ST-SAWDUST', 'ST-GREEN-COAT',
  'ST-ELEVATOR-WEIGHT', 'ST-NIGHT-TAPE', 'ST-DOUBLE-ECHO', 'ST-TAILOR-SIZE',
  'ST-BABY-MONITOR', 'ST-LOOP-TUNNEL', 'ST-THIRD-WINDOW', 'ST-VOICE-TEXT',
  'ST-DRY-WELL', 'ST-EXTRA-SHADOW',
];

test('题库包含原有 3 题和新增 60 题，每道新题都有来源记录', () => {
  assert.equal(STORIES.length, 63);
  assert.equal(DARK_STORIES.length, 60);
  assert.doesNotThrow(() => validateStories(STORIES));
  for (const storyId of requiredNewStories) assert.ok(STORIES.some((story) => story.storyId === storyId), storyId);
  for (const story of DARK_STORIES) {
    const sources = CONTENT_SOURCES[story.storyId];
    assert.ok(sources?.length, `${story.storyId} 缺来源`);
    for (const source of sources) {
      assert.match(source.url, /^https:\/\//);
      assert.equal(source.rightsStatus, 'internal-play-license-review-pending');
    }
  }
  for (const storyId of Object.keys(CONTENT_SOURCES)) assert.ok(DARK_STORIES.some((story) => story.storyId === storyId), `多余来源 ${storyId}`);
});

test('63 道题的 rubric 均能确定性地得到满分，公开卡片不泄露汤底', () => {
  const seaStory = STORIES.find((story) => story.storyId === 'ST-SEA');
  assert.ok(seaStory);
  assert.equal(seaStory.path.some((item) => item.includes('汤面')), false, 'ST-SEA path 不应含“汤面”');
  assert.equal(seaStory.milestones.some((item) => item.guide.includes('汤面')), false, 'ST-SEA milestones 不应含“汤面”');
  assert.equal(seaStory.manualHints.some((item) => item.includes('汤面')), false, 'ST-SEA manualHints 不应含“汤面”');

  for (const story of STORIES) {
    assert.equal(story.theme.includes('汤'), false, `${story.storyId} theme 不应含“汤”字：${story.theme}`);
    for (const milestone of story.milestones) {
      assert.equal(milestone.guide.includes('汤'), false, `${story.storyId}.${milestone.milestoneId} guide 不应含“汤”字：${milestone.guide}`);
    }
    for (const [index, hint] of story.manualHints.entries()) {
      assert.equal(hint.includes('汤'), false, `${story.storyId}.manualHints[${index}] 不应含“汤”字：${hint}`);
    }
    const result = scoreSubmission(story, {
      event: story.rubric.map((item) => item.keys[0]).join('，'),
      people: '',
      motive: '',
      twist: '',
    });
    assert.equal(result.score, 100, story.storyId);
    assert.equal(result.coreCausal, 1, story.storyId);
    assert.equal(result.reverse, 1, story.storyId);
    const publicCard = publicStory(story) as unknown as Record<string, unknown>;
    for (const secretField of ['answer', 'path', 'intro', 'facts', 'rubric', 'manualHints']) {
      assert.equal(secretField in publicCard, false, `${story.storyId}.${secretField}`);
    }
  }
  for (const story of DARK_STORIES.slice(40)) {
    const official = scoreSubmission(story, {
      event: story.answer,
      people: '',
      motive: '',
      twist: '',
    });
    assert.equal(official.score, 100, `${story.storyId} 官方答案未达满分`);
    assert.equal(official.coreCausal, 1, `${story.storyId} 官方答案核心因果未满`);
    assert.equal(official.reverse, 1, `${story.storyId} 官方答案核心反转未满`);
  }
});

test('新增题的每条事实都有可命中问法，且规则演示与确定性裁决一致', async () => {
  const host = new RuleDemoHost();
  for (const story of DARK_STORIES) {
    for (const fact of story.facts) {
      const question = `请确认，${fact.patterns[0]}吗？`;
      const understanding = await host.understand({
        questionId: `${story.storyId}.${fact.factId}`,
        question,
        story: {
          storyId: story.storyId,
          title: story.title,
          noodle: story.noodle,
          bankVersion: story.bankVersion,
          schemaVersion: story.schemaVersion,
          promptVersion: story.promptVersion,
          modelPolicyVersion: story.modelPolicyVersion,
        },
        factOptions: story.facts.map((item) => ({
          factId: item.factId,
          type: item.type,
          statement: item.statement,
          patterns: item.patterns,
        })),
        history: [],
      });
      assert.ok(
        understanding.candidateFactIds.includes(fact.factId),
        `${story.storyId}/${fact.factId} 未命中：${question}`,
      );
      const result = adjudicate(story, fact.factId, {
        ...understanding,
        candidateFactIds: [fact.factId],
        compound: false,
        subQuestions: [question],
        falsePremise: false,
      }, []);
      assert.equal(result.decision.normalizedAnswerType, fact.answer, `${story.storyId}/${fact.factId}`);
    }
  }
});

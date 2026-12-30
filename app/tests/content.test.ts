import assert from 'node:assert/strict';
import test from 'node:test';
import { adjudicate } from '../src/server/ai/adjudicator';
import { publicStory, STORIES, validateStories } from '../src/server/content';
import { CONTENT_SOURCES } from '../src/server/content-sources';
import { RuleDemoHost } from '../src/server/host';
import { scoreSubmission } from '../src/server/scoring';
import { DARK_STORIES } from '../src/server/story-bank-dark';

const midnightStoryIds = new Set([
  'ST-FROZEN-TUBE', 'ST-WARM-SAUSAGE', 'ST-SEVENTH-NAIL', 'ST-CAMERA-COAT', 'ST-GLASS-EYE-ID',
  'ST-SAFE-WORD', 'ST-URN-RIB', 'ST-FOURTH-FLOOR-LIFT', 'ST-POSTMORTEM-CONDOM', 'ST-BITTEN-RING',
]);

const requiredNewStories = [
  'ST-COUNT', 'ST-PHONE', 'ST-PAINTING', 'ST-WINDOW-RAIN', 'ST-MOUNTAIN', 'ST-KNOCK',
  'ST-FIFTH', 'ST-APPLE', 'ST-PEEPHOLE-BLACK', 'ST-RED-EYE', 'ST-OLD-CLOTHES',
  'ST-ASH-POWDER', 'ST-EXECUTIONER-MASK', 'ST-SAWDUST', 'ST-GREEN-COAT',
  'ST-ELEVATOR-WEIGHT', 'ST-NIGHT-TAPE', 'ST-DOUBLE-ECHO', 'ST-TAILOR-SIZE',
  'ST-BABY-MONITOR', 'ST-LOOP-TUNNEL', 'ST-THIRD-WINDOW', 'ST-VOICE-TEXT',
  'ST-DRY-WELL', 'ST-EXTRA-SHADOW',
  'ST-PAJAMA-SKIN', 'ST-BLIND-MASSAGE', 'ST-MINI-FRIDGE', 'ST-BACK-STITCH',
  'ST-HOT-SPRING', 'ST-TAKEOUT-BOX', 'ST-GLASS-JAR', 'ST-NIGHT-MEASURE',
  'ST-WEDDING-TAPE', 'ST-EXTRA-TEETH',
  'ST-HIGH-BEAMS', 'ST-SHORT-RINGS', 'ST-DOOR-HOOK',
  'ST-GRAZING', 'ST-GREEN-TEETH', 'ST-DRY-PASSENGER', 'ST-APPLAUSE',
  ...midnightStoryIds,
];

test('题库包含原有 3 题和新增 87 题，每道新题都有来源记录', () => {
  assert.equal(STORIES.length, 90);
  assert.equal(DARK_STORIES.length, 87);
  assert.doesNotThrow(() => validateStories(STORIES));
  for (const storyId of requiredNewStories) assert.ok(STORIES.some((story) => story.storyId === storyId), storyId);
  for (const story of DARK_STORIES) {
    const sources = CONTENT_SOURCES[story.storyId];
    assert.ok(sources?.length, `${story.storyId} 缺来源`);
    for (const source of sources) {
      if (source.rightsStatus === 'internal-original') {
        assert.equal(source.url, '');
      } else {
        assert.match(source.url, /^https:\/\//);
        assert.equal(source.rightsStatus, 'internal-play-license-review-pending');
      }
    }
  }
  for (const storyId of Object.keys(CONTENT_SOURCES)) assert.ok(DARK_STORIES.some((story) => story.storyId === storyId), `多余来源 ${storyId}`);
});

test('90 道题的 rubric 均能确定性地得到满分，公开卡片不泄露汤底', () => {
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
  for (const story of STORIES) {
    const isMidnight = midnightStoryIds.has(story.storyId);
    if (isMidnight) {
      assert.ok(
        story.answer.length >= 400 && story.answer.length <= 700,
        `${story.storyId} 深夜场 answer 长度应在 400~700 字之间，实际 ${story.answer.length}`,
      );
      assert.deepEqual(
        story.rubric.map((item) => item.weight),
        [15, 25, 25, 35],
        `${story.storyId} 深夜场 rubric 权重应为 [15, 25, 25, 35]`,
      );
      assert.deepEqual(
        story.rubric.map((item) => item.core),
        [false, true, true, true],
        `${story.storyId} 深夜场 rubric 后三项应为 core: true`,
      );
    } else {
      assert.ok(
        story.answer.length >= 80 && story.answer.length <= 200,
        `${story.storyId} answer 长度应在 80~200 字之间，实际 ${story.answer.length}`,
      );
    }
    assert.doesNotMatch(
      story.answer,
      /原故事无法确认|改编时|甚至可能|与[^，。；]{1,12}有关/,
      `${story.storyId} answer 不应含元叙事或含糊表述：${story.answer}`,
    );
    if (story.storyId !== 'ST-SEA') {
      assert.equal(story.answer.includes('汤'), false, `${story.storyId} answer 不应含“汤”字`);
    }
    for (const item of story.rubric) {
      for (const key of item.keys) {
        assert.ok(
          [...key.trim()].length > 1,
          `${story.storyId}.${item.id} 存在单字或过短 key：${key}`,
        );
      }
    }
    const official = scoreSubmission(story, {
      event: story.answer,
      people: '',
      motive: '',
      twist: '',
    });
    assert.equal(official.score, 100, `${story.storyId} 官方答案未达满分：${official.score}`);
    assert.equal(official.coreCausal, 1, `${story.storyId} 官方答案核心因果未满`);
    assert.equal(official.reverse, 1, `${story.storyId} 官方答案核心反转未满`);
    const noodleCopy = scoreSubmission(story, {
      event: story.noodle,
      people: '',
      motive: '',
      twist: '',
    });
    assert.equal(noodleCopy.coreCausal, 0, `${story.storyId} 照抄汤面不应命中核心因果`);
    assert.equal(noodleCopy.reverse, 0, `${story.storyId} 照抄汤面不应命中核心反转`);
    assert.equal(noodleCopy.score, 0, `${story.storyId} 照抄汤面应得 0 分，实际 ${noodleCopy.score}`);
  }

  // 真人自然作答回归样例：不照抄官方汤底也应稳定高分/满分
  const naturalCases: Array<[string, string]> = [
    ['ST-GRAZING', '女邻居受伤了，爬过草坪到门口撞门求救'],
    ['ST-GREEN-TEETH', '停尸房的守卫梦游时啃尸体，牙上沾了荧光粉'],
    ['ST-DRY-PASSENGER', '四个人抬着有盖的棺材，里面是死人'],
    ['ST-APPLAUSE', '我是盲人，断粮后说好各砍一只手，结果只砍了我的手'],
    ['ST-HIGH-BEAMS', '后座藏着持刀的人，货车司机闪灯提醒我，把那个人吓得缩回去'],
    ['ST-SHORT-RINGS', '我是保姆，长铃才是外线，短铃是内线，陌生人在屋里'],
    ['ST-DOOR-HOOK', '逃犯用钩子勾住门把手，车一开就把钩子拽掉了'],
    ['ST-BALL', '邻居的狗叼走球，次日找回，还多了个玩伴'],
    ['ST-PHONE', '手机一直在家，小偷溜进屋接了朋友电话，回来时还躲在家里'],
    ['ST-STOPPED-CLOCK', '凶手藏尸时碰到了停了很久的钟，钟又开始走了'],
    ['ST-EXECUTIONER-MASK', '城里只有一个刽子手，认出当年处决丈夫的面罩，朋友就是刽子手'],
    ['ST-ELEVATOR-WEIGHT', '电梯没坏，鬼魂导致超重，从镜子里看见它们'],
    ['ST-DOUBLE-ECHO', '小偷接了客厅旧手机，走到卧室门口拧门把手'],
    ['ST-FROZEN-TUBE', '正常样本应在二到八摄氏度转运盒里；保安是妻子前男友，伪造下午三点出库时间和伪签名想掉包，撞见护士后勒死护士并塞进深冷冻存柜，他想让妻子怀上自己的孩子'],
    ['ST-WARM-SAUSAGE', '父亲被活关在地下室等到头七当天才放血；母亲灌了人血人肉血肠并拿错端上家祭桌，同一张案板砸碎头部和下颌后剁肉馅混入牙冠，为了阻止转房产并让情妇吃下父亲'],
    ['ST-BITTEN-RING', '前未婚夫被新娘与现新郎合谋杀害埋在新房花园；戒托暗格藏保险柜密码，挖尸砍指取戒并磨掉旧名改刻；真戒圈口大抹喜油盖腐土味；司仪是前未婚夫多年未见的哥哥，认出家族旧刻花'],
  ];
  for (const [storyId, answer] of naturalCases) {
    const story = STORIES.find((item) => item.storyId === storyId)!;
    const result = scoreSubmission(story, { event: answer, people: '', motive: '', twist: '' });
    assert.equal(result.score, 100, `${storyId} 自然作答未达满分：${result.score}`);
  }

  // 反例：遗漏或错猜核心反转（新朋友就是刽子手）不得命中 reverse 或拿到满分
  const maskStory = STORIES.find((item) => item.storyId === 'ST-EXECUTIONER-MASK')!;
  for (const wrongTwist of [
    '城里只有一个刽子手，寡妇认出当年处决丈夫的面罩',
    '城里只有一个刽子手，寡妇认出当年处决丈夫的面罩，新朋友就是面罩收藏者',
  ]) {
    const incompleteMask = scoreSubmission(maskStory, { event: wrongTwist, people: '', motive: '', twist: '' });
    assert.equal(incompleteMask.reverse, 0, `遗漏或错猜核心反转不应命中 reverse：${wrongTwist}`);
    assert.ok(incompleteMask.score < 100, `遗漏或错猜核心反转不应获得满分：${wrongTwist}`);
  }

  // 深夜场反例：遗漏核心反转不得命中 reverse 或拿到满分
  const midnightNegativeCases: Array<[string, string]> = [
    ['ST-FROZEN-TUBE', '正常样本应在二到八摄氏度转运盒里，保安伪造下午三点出库时间和伪签名想掉包，撞见护士后把原管塞进深冷冻存柜并推入冷库'],
    ['ST-BITTEN-RING', '前未婚夫被新娘与现新郎合谋杀害埋在新房花园，戒托暗格藏保险柜密码，她前夜挖开旧坑取戒并改刻，真戒圈口大用喜油盖腐土味'],
    ['ST-POSTMORTEM-CONDOM', '婚前协议写明无子嗣财产归情人，情人洗澡时妻子偷配公寓钥匙入室勒死丈夫并带走真套，准备人工授精生下遗腹子'],
  ];
  for (const [storyId, incomplete] of midnightNegativeCases) {
    const story = STORIES.find((item) => item.storyId === storyId)!;
    const result = scoreSubmission(story, { event: incomplete, people: '', motive: '', twist: '' });
    assert.equal(result.reverse, 0, `${storyId} 遗漏核心反转不应命中 reverse：${incomplete}`);
    assert.ok(result.score < 100, `${storyId} 遗漏核心反转不应获得满分：${incomplete}`);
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

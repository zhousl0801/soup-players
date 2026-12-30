export interface ContentSource {
  label: string;
  url: string;
  accessedAt: string;
  rightsStatus: 'internal-play-license-review-pending' | 'internal-original';
}

const HORROR: ContentSource = {
  label: 'Lateral Thinking Puzzles：30 个恐怖海龟汤',
  url: 'https://lateralthinkingpuzzles.org/zh/blog/hai-gui-tang-ti-mu-kong-bu',
  accessedAt: '2026-12-25',
  rightsStatus: 'internal-play-license-review-pending',
};
const DARK: ContentSource = {
  label: 'Lateral Thinking Puzzles：20 个暗黑经典',
  url: 'https://lateralthinkingpuzzles.org/zh/blog/hai-gui-tang-hei-tang',
  accessedAt: '2026-12-25',
  rightsStatus: 'internal-play-license-review-pending',
};
const MADE: ContentSource = {
  label: '梦造者工作室：情境猜谜题库',
  url: 'https://madestudio.com.tw/zh/games/turtle-soup/',
  accessedAt: '2026-12-25',
  rightsStatus: 'internal-play-license-review-pending',
};
const KNOCK: ContentSource = {
  label: '哔哩哔哩专栏：绝对精彩的两道黑汤《敲门》',
  url: 'https://www.bilibili.com/read/cv18211735/?opus_fallback=1',
  accessedAt: '2026-12-25',
  rightsStatus: 'internal-play-license-review-pending',
};
const DARK_ADAPTED: ContentSource = {
  label: '经典恐怖悬疑黑汤母题改编（内部试玩原创化，待权属复核）',
  url: 'https://lateralthinkingpuzzles.org/zh/blog/hai-gui-tang-hei-tang',
  accessedAt: '2026-12-25',
  rightsStatus: 'internal-play-license-review-pending',
};
const HORROR_ADAPTED: ContentSource = {
  label: '恐怖海龟汤公开母题改编（内部试玩原创化，待权属复核）',
  url: 'https://lateralthinkingpuzzles.org/zh/blog/hai-gui-tang-ti-mu-kong-bu',
  accessedAt: '2026-12-25',
  rightsStatus: 'internal-play-license-review-pending',
};
const ORIGINAL: ContentSource = {
  label: '本轮对话原创黑汤（内部试玩）',
  url: '',
  accessedAt: '2026-12-25',
  rightsStatus: 'internal-original',
};
const ORIGINAL_MIDNIGHT: ContentSource = {
  label: '深夜场原创高难黑汤（内部试玩）',
  url: '',
  accessedAt: '2026-12-28',
  rightsStatus: 'internal-original',
};

/** Server-side provenance ledger; never included in public story snapshots. */
const BILI_CLASSICS: ContentSource = {
  label: '小冷不冷piggy：典中典一定要试试，亲测好玩（第 2、3、6 题）',
  url: 'https://www.bilibili.com/opus/686057137914249253',
  accessedAt: '2026-12-29',
  rightsStatus: 'internal-play-license-review-pending',
};

export const CONTENT_SOURCES: Record<string, ContentSource[]> = {
  'ST-GRAZING': [BILI_CLASSICS],
  'ST-GREEN-TEETH': [BILI_CLASSICS],
  'ST-DRY-PASSENGER': [BILI_CLASSICS],
  'ST-APPLAUSE': [{
    label: '小冷不冷piggy：亲测好玩，暗黑恐怖海龟汤（第 1 题）',
    url: 'https://www.bilibili.com/opus/663757281203060736',
    accessedAt: '2026-12-29',
    rightsStatus: 'internal-play-license-review-pending',
  }],
  'ST-COUNT': [HORROR, MADE],
  'ST-PHONE': [HORROR],
  'ST-PAINTING': [DARK],
  'ST-WINDOW-RAIN': [HORROR],
  'ST-MOUNTAIN': [DARK],
  'ST-KNOCK': [KNOCK],
  'ST-FIFTH': [MADE],
  'ST-APPLE': [HORROR, MADE],
  'ST-UNDER-BED': [HORROR],
  'ST-STOPPED-CLOCK': [HORROR],
  'ST-PEEPHOLE-BLACK': [MADE],
  'ST-NEXT-ROOM': [HORROR],
  'ST-FIRE': [HORROR],
  'ST-BLINK': [HORROR],
  'ST-MORGUE': [HORROR],
  'ST-CEILING': [HORROR],
  'ST-CHILD-DRAWING': [HORROR],
  'ST-GROUP-PHOTO': [HORROR],
  'ST-TOGETHER': [HORROR],
  'ST-TWICE-A-DAY': [HORROR],
  'ST-CORNER': [HORROR],
  'ST-FIND-FRIEND': [HORROR],
  'ST-BALCONY': [HORROR],
  'ST-HOME-ALONE': [HORROR],
  'ST-BIRTHDAY': [HORROR],
  'ST-BIRTHDAY-DAD': [HORROR],
  'ST-DID-YOU-SEE': [HORROR],
  'ST-FAMILIAR-STRANGER': [HORROR],
  'ST-HAUNTED-HOUSE': [DARK],
  'ST-STORM-DEATH': [DARK],
  'ST-NIGHT-GUARD': [DARK],
  'ST-LAST-WORDS': [DARK],
  'ST-HUSBAND-CLOSET': [DARK],
  'ST-STRANGE-DREAM': [DARK],
  'ST-CLEANER': [DARK],
  'ST-STRANGE-LETTER': [DARK],
  'ST-MISSING-FRIEND': [DARK],
  'ST-RED-EYE': [MADE],
  'ST-FUNERAL-MAN': [DARK],
  'ST-OLD-CLOTHES': [MADE],
  'ST-ASH-POWDER': [DARK],
  'ST-EXECUTIONER-MASK': [DARK],
  'ST-SAWDUST': [DARK_ADAPTED],
  'ST-GREEN-COAT': [DARK_ADAPTED],
  'ST-ELEVATOR-WEIGHT': [HORROR_ADAPTED],
  'ST-NIGHT-TAPE': [HORROR_ADAPTED],
  'ST-DOUBLE-ECHO': [HORROR_ADAPTED],
  'ST-TAILOR-SIZE': [DARK_ADAPTED],
  'ST-BABY-MONITOR': [HORROR_ADAPTED],
  'ST-LOOP-TUNNEL': [HORROR_ADAPTED],
  'ST-WARD-ZERO': [HORROR_ADAPTED],
  'ST-SUBWAY-SMILE': [DARK_ADAPTED],
  'ST-FAMILY-PHOTO': [DARK_ADAPTED],
  'ST-THIRD-WINDOW': [DARK_ADAPTED],
  'ST-VOICE-TEXT': [HORROR_ADAPTED],
  'ST-DOOR-SCRATCH': [HORROR_ADAPTED],
  'ST-DRY-WELL': [DARK_ADAPTED],
  'ST-AQUARIUM': [DARK_ADAPTED],
  'ST-RED-SCARF': [DARK_ADAPTED],
  'ST-EXTRA-SHADOW': [HORROR_ADAPTED],
  'ST-PAJAMA-SKIN': [ORIGINAL],
  'ST-BLIND-MASSAGE': [ORIGINAL],
  'ST-MINI-FRIDGE': [ORIGINAL],
  'ST-BACK-STITCH': [ORIGINAL],
  'ST-HOT-SPRING': [ORIGINAL],
  'ST-TAKEOUT-BOX': [ORIGINAL],
  'ST-GLASS-JAR': [ORIGINAL],
  'ST-NIGHT-MEASURE': [ORIGINAL],
  'ST-WEDDING-TAPE': [ORIGINAL],
  'ST-EXTRA-TEETH': [ORIGINAL],
  'ST-HIGH-BEAMS': [{
    label: 'Wikipedia：Killer in the backseat（都市传说）',
    url: 'https://en.wikipedia.org/wiki/Killer_in_the_backseat',
    accessedAt: '2026-12-29',
    rightsStatus: 'internal-play-license-review-pending',
  }],
  'ST-SHORT-RINGS': [{
    label: 'Wikipedia：The babysitter and the man upstairs（都市传说）',
    url: 'https://en.wikipedia.org/wiki/The_babysitter_and_the_man_upstairs',
    accessedAt: '2026-12-29',
    rightsStatus: 'internal-play-license-review-pending',
  }],
  'ST-DOOR-HOOK': [{
    label: 'Wikipedia：The Hook（都市传说）',
    url: 'https://en.wikipedia.org/wiki/The_Hook',
    accessedAt: '2026-12-29',
    rightsStatus: 'internal-play-license-review-pending',
  }],
  'ST-FROZEN-TUBE': [ORIGINAL_MIDNIGHT],
  'ST-WARM-SAUSAGE': [ORIGINAL_MIDNIGHT],
  'ST-SEVENTH-NAIL': [ORIGINAL_MIDNIGHT],
  'ST-CAMERA-COAT': [ORIGINAL_MIDNIGHT],
  'ST-GLASS-EYE-ID': [ORIGINAL_MIDNIGHT],
  'ST-SAFE-WORD': [ORIGINAL_MIDNIGHT],
  'ST-URN-RIB': [ORIGINAL_MIDNIGHT],
  'ST-FOURTH-FLOOR-LIFT': [ORIGINAL_MIDNIGHT],
  'ST-POSTMORTEM-CONDOM': [ORIGINAL_MIDNIGHT],
  'ST-BITTEN-RING': [ORIGINAL_MIDNIGHT],
};

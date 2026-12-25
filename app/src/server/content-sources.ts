export interface ContentSource {
  label: string;
  url: string;
  accessedAt: string;
  rightsStatus: 'internal-play-license-review-pending';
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

/** Server-side provenance ledger; never included in public story snapshots. */
export const CONTENT_SOURCES: Record<string, ContentSource[]> = {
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
};

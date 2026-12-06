import { defaultWordProgress } from '../../shared/validation.ts';
import type { WordEntry } from '../types/word.ts';

/**
 * A small, curated starter pack of genuine UK 11+ vocabulary words so the app
 * is immediately useful to try out (and can be edited or deleted freely).
 */
export function createStarterWords(): WordEntry[] {
  const now = new Date().toISOString();
  const base = [
    {
      id: 'starter_benevolent',
      word: 'benevolent',
      partOfSpeech: 'adjective' as const,
      syllables: 'be·nev·o·lent',
      definition: 'Kind, generous, and wanting to help other people.',
      definitions: [
        'Kind, generous, and wanting to help other people.',
        'Showing genuine goodwill and caring about others’ wellbeing.',
        'Warm-hearted and eager to do good deeds for those around you.',
      ],
      exampleSentences: [
        'The benevolent headteacher opened the library early so pupils could stay warm before school.',
        'A benevolent neighbour left a basket of freshly picked apples on our doorstep.',
      ],
      distractors: [
        'Strict, impatient, and quick to scold people for small mistakes.',
        'Very nervous or uneasy about something that might happen soon.',
        'Clever at persuading people to agree with an unfair plan.',
        'Extremely proud of your own achievements and eager to boast.',
      ],
      synonyms: ['kind', 'generous', 'charitable'],
      antonyms: ['malevolent', 'unkind', 'selfish'],
      spellingTip: "Think of Latin 'bene' (good) + 'vol' (wishing) + '-ent'.",
      tags: ['11+ Starter', 'Adjectives'],
    },
    {
      id: 'starter_reluctant',
      word: 'reluctant',
      partOfSpeech: 'adjective' as const,
      syllables: 're·luc·tant',
      definition: 'Unwilling or hesitant to do something.',
      definitions: [
        'Unwilling or hesitant to do something.',
        'Holding back because you do not really want to take part.',
        'Slow to agree because you feel unsure or unenthusiastic.',
      ],
      exampleSentences: [
        'Maya was reluctant to leave the warm sitting room for a walk in the pouring rain.',
        'He gave a reluctant nod and handed over his favourite cricket bat.',
      ],
      distractors: [
        'Eager and enthusiastic to start a new challenge straight away.',
        'Completely exhausted after working hard all afternoon.',
        'Unable to remember an important detail when asked.',
        'Quietly pleased with the result of a difficult competition.',
      ],
      synonyms: ['hesitant', 'unwilling', 'loath'],
      antonyms: ['eager', 'willing', 'enthusiastic'],
      spellingTip: "Remember the '-ant' ending: re + luct + ant.",
      tags: ['11+ Starter', 'Adjectives'],
    },
    {
      id: 'starter_accommodate',
      word: 'accommodate',
      partOfSpeech: 'verb' as const,
      syllables: 'ac·com·mo·date',
      definition: 'To provide enough room or a place to stay for someone.',
      definitions: [
        'To provide enough room or a place to stay for someone.',
        'To fit someone’s needs by adjusting plans or arrangements.',
        'To have enough space to hold a group of people or things comfortably.',
      ],
      exampleSentences: [
        'The village hall can comfortably accommodate two hundred guests for the autumn concert.',
        'The museum changed the tour times to accommodate our school coach.',
      ],
      distractors: [
        'To collect a large pile of objects slowly over many years.',
        'To travel alongside someone so they do not have to walk alone.',
        'To praise someone publicly for doing an excellent piece of work.',
        'To argue politely until both sides reach a fair agreement.',
      ],
      synonyms: ['house', 'lodge', 'adapt to'],
      antonyms: ['turn away', 'exclude'],
      spellingTip: "Big enough to hold TWO c's and TWO m's: a-cc-o-mm-odate.",
      tags: ['11+ Starter', 'Tricky Spelling'],
    },
    {
      id: 'starter_mischievous',
      word: 'mischievous',
      partOfSpeech: 'adjective' as const,
      syllables: 'mis·chie·vous',
      definition: 'Playfully causing minor trouble or teasing in a lighthearted way.',
      definitions: [
        'Playfully causing minor trouble or teasing in a lighthearted way.',
        'Fond of cheekily playing tricks without meaning real harm.',
        'Showing a cheeky, playful desire to stir up harmless trouble.',
      ],
      exampleSentences: [
        'The mischievous puppy hid one of Dad’s slippers behind the sofa.',
        'With a mischievous grin, she swapped the salt and sugar labels.',
      ],
      distractors: [
        'Deeply mysterious and impossible to explain with normal clues.',
        'Easily frightened by sudden noises or unfamiliar places.',
        'Carelessly breaking things without noticing the mess left behind.',
        'Unusually serious and unwilling to join in with any games.',
      ],
      synonyms: ['playful', 'naughty', 'impish'],
      antonyms: ['well-behaved', 'obedient', 'earnest'],
      spellingTip: "Only THREE syllables: mis-chie-vous (no extra 'i' after the v!).",
      tags: ['11+ Starter', 'Tricky Spelling'],
    },
    {
      id: 'starter_imminent',
      word: 'imminent',
      partOfSpeech: 'adjective' as const,
      syllables: 'im·mi·nent',
      definition: 'About to happen very soon.',
      definitions: [
        'About to happen very soon.',
        'Likely to arrive or take place at any moment now.',
        'Close at hand and just moments away from beginning.',
      ],
      exampleSentences: [
        'Dark thunderclouds gathered above the pitch, warning us that a storm was imminent.',
        'The station announcer warned passengers that the train’s departure was imminent.',
      ],
      distractors: [
        'Famous, respected, and well known for great skill in a subject.',
        'Lasting forever without ever changing or fading away.',
        'Happening only once in a while at unpredictable moments.',
        'Too tiny or unimportant to make any noticeable difference.',
      ],
      synonyms: ['impending', 'approaching', 'looming'],
      antonyms: ['distant', 'remote', 'unlikely'],
      spellingTip: "Starts with 'im-' + 'mi' + '-nent' (unlike 'eminent', which means famous).",
      tags: ['11+ Starter', 'Confusable Words'],
    },
    {
      id: 'starter_perseverance',
      word: 'perseverance',
      partOfSpeech: 'noun' as const,
      syllables: 'per·se·ver·ance',
      definition: 'Continuing to try steadily at something difficult without giving up.',
      definitions: [
        'Continuing to try steadily at something difficult without giving up.',
        'Determination to keep going even when a task takes lots of effort.',
        'Refusing to quit and working patiently until you succeed.',
      ],
      exampleSentences: [
        'Learning to play the violin piece smoothly took weeks of quiet perseverance.',
        'Her perseverance paid off when she finally solved the tricky logic puzzle.',
      ],
      distractors: [
        'The habit of checking every single detail twice to avoid careless errors.',
        'A sudden burst of luck that helps you win without much practice.',
        'The feeling of calm relief after finishing a long and tiring task.',
        'A polite refusal to take part in an activity you think is unfair.',
      ],
      synonyms: ['determination', 'persistence', 'tenacity'],
      antonyms: ['surrender', 'apathy', 'quitting'],
      spellingTip: "Think 'per-SEVERE-ance': per + sever + ance.",
      tags: ['11+ Starter', 'Tricky Spelling'],
    },
  ];

  return base.map((item) => ({
    ...item,
    progress: defaultWordProgress(now),
    createdAt: now,
    updatedAt: now,
  }));
}

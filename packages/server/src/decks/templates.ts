/** The decks people can start from. Written as the same slides create_deck takes. */

import type { PresetName } from '@open-artifact/deck';

export interface BuiltInDeck {
  id: string;
  title: string;
  description: string;
  preset: PresetName;
  slides: Array<Record<string, unknown>>;
}

const s = (layout: string, content: Record<string, unknown>, notes?: string) => ({ layout, content, ...(notes ? { notes } : {}) });
const chart = (props: Record<string, unknown>) => ({ type: 'chart', props });
const table = (rows: string[][]) => ({ type: 'table', props: { rows } });

export const BUILT_IN_DECKS: readonly BuiltInDeck[] = [
  {
    id: 'deck_pitch', title: 'Pitch', description: 'Ten minutes with an investor or a buyer.', preset: 'studio',
    slides: [
      s('title', { kicker: 'Company name', title: 'What you do, in one line', subtitle: 'Who it is for and why now' }),
      s('title_content', { title: 'The problem costs people time every day', body: '- **Who feels it:** the person and their job\n- **What they do today:** the workaround\n- **What it costs:** hours, money or risk' }, 'Tell one customer’s story here.'),
      s('image_right', { title: 'We take the work away', body: 'Say what the product does in two sentences.\n\n- First thing it does\n- Second thing it does' }),
      s('big_number', { title: 'The market is large enough', number: '$0B', caption: 'What this counts, and where the figure comes from' }),
      s('visual', { title: 'Customers are growing', visual: chart({ kind: 'bar', categories: ['Q1', 'Q2', 'Q3', 'Q4'], series: [{ name: 'Customers', values: [10, 20, 35, 60] }], show_values: true }), caption: 'Sample figures. Double-click the chart to put yours in.' }),
      s('comparison', { title: 'Why we win', heading_1: 'The usual way', body: '- Slow to set up\n- Priced per seat\n- Needs training', heading_2: 'With us', body_2: '- Running in a day\n- Priced by use\n- Nothing to learn' }),
      s('three_column', { title: 'The team has done this before', body: '**Name**\nRole. Where they worked and what they built.', body_2: '**Name**\nRole. Where they worked and what they built.', body_3: '**Name**\nRole. Where they worked and what they built.' }),
      s('closing', { title: 'What we are asking for', subtitle: 'The amount, what it pays for, and how to reach you' }),
    ],
  },
  {
    id: 'deck_review', title: 'Quarterly review', description: 'What happened, why, and what comes next.', preset: 'harbor',
    slides: [
      s('title', { kicker: 'Quarter and year', title: 'Quarterly review', subtitle: 'Team name' }),
      s('title_content', { title: 'The quarter in three lines', body: '- What went well\n- What did not\n- What we need decided today' }),
      s('visual', { title: 'Say what the trend means', visual: chart({ kind: 'line', categories: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun'], series: [{ name: 'Actual', values: [40, 44, 43, 51, 56, 62] }, { name: 'Plan', values: [42, 45, 48, 51, 54, 57] }] }), caption: 'Sample figures' }),
      s('visual', { title: 'Where we stand against our goals', visual: table([['Goal', 'Target', 'Actual', 'Status'], ['First goal', '100', '104', 'Met'], ['Second goal', '40', '31', 'Behind'], ['Third goal', '12', '12', 'Met']]) }),
      s('comparison', { title: 'What we learned', heading_1: 'Keep doing', body: '- Something that worked\n- And why', heading_2: 'Change', body_2: '- Something that did not\n- What replaces it' }),
      s('closing', { title: 'Decisions we need', subtitle: 'One line for each, with a name against it' }),
    ],
  },
  {
    id: 'deck_status', title: 'Project update', description: 'Progress, risks and next steps in five slides.', preset: 'ledger',
    slides: [
      s('title', { kicker: 'Project update', title: 'Project name', subtitle: 'Date' }),
      s('three_column', { title: 'On track for the launch date', body: '**Done**\n- Item\n- Item', body_2: '**In progress**\n- Item\n- Item', body_3: '**Next**\n- Item\n- Item' }),
      s('visual', { title: 'Milestones', visual: table([['Milestone', 'Owner', 'Date', 'Status'], ['Design agreed', 'Name', '3 March', 'Done'], ['First version', 'Name', '14 April', 'In progress'], ['Launch', 'Name', '20 May', 'Planned']]) }),
      s('title_content', { title: 'Two risks to watch', body: '- **First risk:** what would happen, and what we are doing about it\n- **Second risk:** what would happen, and what we are doing about it' }),
      s('closing', { title: 'What we need from you', subtitle: 'The one or two things that unblock the team' }),
    ],
  },
  {
    id: 'deck_strategy', title: 'Strategy', description: 'The case for a choice, and the plan behind it.', preset: 'graphite',
    slides: [
      s('title', { kicker: 'Strategy', title: 'The choice, stated plainly', subtitle: 'For the people who will decide' }),
      s('quote', { quote: 'A customer’s own words about why this matters.', attribution: 'Name, role' }),
      s('visual', { title: 'Where the money comes from today', visual: chart({ kind: 'donut', categories: ['Core', 'Services', 'New'], series: [{ name: 'Revenue', values: [62, 27, 11] }], show_values: true, format: { suffix: '%' } }), caption: 'Sample figures' }),
      s('section', { title: 'What we will do', subtitle: 'And what we will stop' }),
      s('two_column', { title: 'Three bets, and what they replace', body: '**We will**\n- First bet\n- Second bet\n- Third bet', body_2: '**We will stop**\n- First thing\n- Second thing' }),
      s('visual', { title: 'The first year', visual: table([['Quarter', 'What ships', 'How we will know'], ['Q1', 'First step', 'Measure'], ['Q2', 'Second step', 'Measure'], ['Q3', 'Third step', 'Measure']]) }),
      s('closing', { title: 'The decision', subtitle: 'What happens if we say yes, and when' }),
    ],
  },
  {
    id: 'deck_workshop', title: 'Workshop', description: 'An agenda, an exercise and a wrap-up.', preset: 'signal',
    slides: [
      s('title', { kicker: 'Workshop', title: 'What we will work out together', subtitle: 'Date and place' }),
      s('visual', { title: 'The plan for today', visual: table([['Time', 'What', 'Who leads'], ['9:00', 'Welcome', 'Name'], ['9:15', 'Exercise', 'Name'], ['10:30', 'Decisions', 'Name']]) }),
      s('section', { title: 'Exercise', subtitle: 'Twenty minutes in pairs' }),
      s('title_content', { title: 'How it works', body: '1. Write down every idea, one to a note\n2. Group the ones that belong together\n3. Vote for the three that matter most' }),
      s('two_column', { title: 'What we heard', body: '**Themes**\n- Theme\n- Theme', body_2: '**Open questions**\n- Question\n- Question' }),
      s('closing', { title: 'Who does what next', subtitle: 'A name and a date for each action' }),
    ],
  },
  {
    id: 'deck_talk', title: 'Talk', description: 'Few words, big type. For speaking on a stage.', preset: 'plum',
    slides: [
      s('title', { title: 'The title of your talk', subtitle: 'Your name' }),
      s('big_number', { title: 'Open with something surprising', number: '1 in 4', caption: 'What the number is about' }, 'Pause. Let people read it.'),
      s('section', { title: 'The idea', subtitle: 'In a single sentence' }),
      s('image_right', { title: 'Show it', body: 'One line about the picture.' }),
      s('quote', { quote: 'The line you want people to repeat.', attribution: 'Who said it' }),
      s('closing', { title: 'Thank you', subtitle: 'Where to find you' }),
    ],
  },
];

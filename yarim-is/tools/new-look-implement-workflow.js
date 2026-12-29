export const meta = {
  name: 'new-look-implement',
  description: 'Seven implementers rewrite the home screen, the çelınc screen (three parts), the result screen, the server rules and the tomorrow poke, each in its own plain copy, and hand in a patch',
  phases: [
    { title: 'Implement', detail: 'one implementer per part, each in its own copy of the foundation commit' },
  ],
}

const ROOT = '/tmp/claude-0/s/553709533056/scratchpad/gorunus'

const PARTS = [
  { key: 'home', what: 'the home screen (apps/mobile/src/app/(app)/(tabs)/index.tsx)' },
  { key: 'page', what: 'the çelınc screen around its today card and its people board (apps/mobile/src/app/(app)/challenge/[id]/index.tsx)' },
  { key: 'today', what: 'the çelınc screen\'s "what do I do today" card (apps/mobile/src/components/challenge/TodayCard.tsx)' },
  { key: 'people', what: 'the çelınc screen\'s people rows and the people × days table (apps/mobile/src/components/challenge/PeopleBoard.tsx)' },
  { key: 'results', what: 'the result screen of a finished çelınc (apps/mobile/src/app/(app)/challenge/[id]/results.tsx)' },
  { key: 'server', what: 'the server: a rematch invites everybody who played, and the detail carries the day grid (apps/server, packages/shared)' },
  { key: 'poke', what: 'the "Yarın 06.45’te dürt beni" reminder (apps/mobile/src/hooks/tomorrowPoke.ts, services/reminders.ts)' },
]

const REPORT_SCHEMA = {
  type: 'object',
  properties: {
    summary: { type: 'string', description: 'What was built, state by state, in plain words. Under 400 words.' },
    decisions: { type: 'array', items: { type: 'string' }, description: 'Choices the owner might want different, one line each.' },
    not_done: { type: 'array', items: { type: 'string' }, description: 'Everything asked for that was not done or only partly done, with the reason. Empty only if nothing is missing.' },
    must_survive: { type: 'array', items: { type: 'string' }, description: 'One line per item of the map\'s must-not-lose list for this part: "<item id>: kept | kept as <where> | dropped because <why>".' },
    checks: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          command: { type: 'string' },
          result: { type: 'string', description: 'The real outcome with numbers, e.g. "1164 passed, 0 failed, 60 suites" or the failing test names.' },
          passed: { type: 'boolean' },
        },
        required: ['command', 'result', 'passed'],
      },
    },
    shared_files_touched: { type: 'array', items: { type: 'string' }, description: 'Files outside this part\'s ownership that were edited, each with why. Empty if none.' },
    tests_left_failing_for_others: { type: 'array', items: { type: 'string' }, description: 'Tests that fail in this copy because they read a part another implementer owns, by name.' },
    spec_table_lines: { type: 'array', items: { type: 'string' }, description: 'Lines for SPEC.md\'s file table for the new files of this part.' },
    patch_path: { type: 'string' },
    patch_files: { type: 'array', items: { type: 'string' }, description: 'The files in the patch (git diff --cached --stat base).' },
  },
  required: ['summary', 'decisions', 'not_done', 'must_survive', 'checks', 'shared_files_touched', 'tests_left_failing_for_others', 'spec_table_lines', 'patch_path', 'patch_files'],
}

function prompt(part) {
  return [
    `You are one of seven implementers giving the KOYDUM app its new look. Your part is "${part.key}": ${part.what}.`,
    '',
    `Read these two files completely before anything else, in this order:`,
    `  1. ${ROOT}/briefs/common.txt   (rules of the repository, the new look, the voice, what the foundation gives you, who owns what, the shared machine, how to hand in)`,
    `  2. ${ROOT}/briefs/${part.key}.txt   (your task)`,
    `They are the specification. Where they name sections of the maps under ${ROOT}/maps/, read those sections whole.`,
    '',
    `Your working copy (edit ONLY inside it): ${ROOT}/agents/${part.key}`,
    `Your output directory (the patch, report.txt, docs.txt if your task asks for one): ${ROOT}/out/${part.key}`,
    '',
    'Ground rules, repeated because they are the ones that break things when forgotten:',
    '- Never touch /home/user/repo or any other directory of the scratchpad. No git worktree, no git stash, no push, no npm install, no new package.',
    '- Your shell starts in /home/user/repo after every command: use absolute paths or `cd <your copy>/apps/mobile && ...` in the same command.',
    '- jest always with --maxWorkers=1 --testTimeout=60000; the first run is slow (cold cache). Give long commands a long timeout.',
    '- Text for users is Turkish at three levels; code, comments, tests and notes are English. No personal data, no keys, no e-mail addresses anywhere.',
    '- Do not weaken a test to make it pass. Do not hide a gap: what you did not finish goes into not_done.',
    '- The other six implementers change their own files at the same time in their own copies. You do not see their work; code against the contracts your task describes.',
    '',
    'Work until your part is complete and its checks pass in your copy. Then write the patch and report.txt as common.txt says and return the structured report. Your final structured output is read by the coordinator who merges the seven patches, not by a person: be exact, give real numbers, and name every test you leave failing and why.',
  ].join('\n')
}

phase('Implement')
const results = await parallel(
  PARTS.map((part) => () =>
    agent(prompt(part), { label: `implement:${part.key}`, phase: 'Implement', schema: REPORT_SCHEMA })
      .then((report) => ({ part: part.key, report }), (error) => ({ part: part.key, error: String(error && error.message ? error.message : error) })),
  ),
)

const out = results.map((r, i) => r || { part: PARTS[i].key, error: 'agent returned nothing' })
log(`implementers finished: ${out.filter((r) => r.report).length} of ${PARTS.length} returned a report`)
return out

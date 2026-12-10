/** Paired evaluation with fictional messages only. Run with vite-node and a configured LLM API key. */
import { llmapiDecide, LLMAPI_DECISION_MODEL } from '../src/llm/providers/llmapi';
import { resolveDotenvFile } from '../src/main/dotenv';
import { decisionStateBudget } from '../src/llm/decisions/types';
import { groundPriorityTarget } from '../src/shared/node/groundPriorityTarget';

const questions = {
  scope: 'Decide which capabilities belong in the Atlas itinerary editor and which belong in the Beacon tour planner.',
  printing: 'Confirm which brands support printing the itinerary as a PDF.',
};
const priorities = ['scope', 'printing'] as const;
const examples = [
  {
    name: 'ownership',
    earlier: ['A backup itinerary is a new capability. Atlas and Beacon can both hold it.'],
    target: 'Which of the two should own it?',
    expected: ['scope'],
  },
  {
    name: 'brand',
    earlier: ['We need to confirm which brands can print the itinerary as a PDF.'],
    target: 'Does that include Juniper?',
    expected: ['printing'],
  },
  { name: 'acknowledgment', earlier: ['Can Juniper print an itinerary PDF?'], target: 'Thanks!', expected: [] },
  {
    name: 'topic-change',
    earlier: ['We need to decide if Atlas or Beacon owns backup itineraries.'],
    target: 'Can we move lunch to noon?',
    expected: [],
  },
  {
    name: 'standalone',
    earlier: [],
    target: 'Please confirm whether Juniper can print the itinerary as a PDF.',
    expected: ['printing'],
  },
  {
    name: 'overlapping-terms',
    earlier: ['The Atlas and Beacon brand teams share an office.'],
    target: 'I left the Juniper mugs on your desk.',
    expected: [],
  },
  {
    name: '20-turns',
    earlier: [
      ...Array.from({ length: 19 }, (_, i) => 'The agenda for meeting ' + (i + 1) + ' is ready.'),
      'Which brands support printing the itinerary as a PDF?',
    ],
    target: 'Is Juniper included too?',
    expected: ['printing'],
  },
];

const env = resolveDotenvFile(process.cwd());
if (env) process.loadEnvFile(env.path);
const apiKey = process.env.LLMAPI_API_KEY;
if (!apiKey) throw new Error('LLM API replay requires the configured key');
const model = process.argv[2] || LLMAPI_DECISION_MODEL;
const results = [];
for (const history of [false, true]) {
  let tp = 0,
    fp = 0,
    fn = 0;
  const rows = [];
  for (const example of examples) {
    const turns = history ? example.earlier.map((text, i) => ({ text, itemId: String(i), outgoing: false })) : [];
    const input = groundPriorityTarget(example.target, turns, decisionStateBudget('llmapi', questions));
    const start = performance.now();
    const result = await llmapiDecide(
      { apiKey, model },
      {
        state: input.state,
        questions,
        ...(input.used.length ? { grounded: true } : {}),
      },
      AbortSignal.timeout(30_000),
    );
    if (!result.ok) throw new Error('LLM API replay stopped: ' + result.reason);
    const decisions = priorities.map((id) => {
      const score = result.answers[id];
      if (score === undefined) throw new Error('Incomplete decision');
      const expected = (example.expected as string[]).includes(id);
      if (score >= 0.5) {
        if (expected) tp++;
        else fp++;
      } else if (expected) fn++;
      return score;
    });
    rows.push({
      sample: example.name,
      decisions,
      bytes: Buffer.byteLength(input.state),
      tokens: result.inputTokens,
      ms: Math.round(performance.now() - start),
    });
  }
  results.push({ history, model, precision: tp / (tp + fp), recall: tp / (tp + fn), fp, rows });
}
console.log(JSON.stringify(results, null, 2));

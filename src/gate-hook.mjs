// Run by agy before every tool call of a job: node gate-hook.mjs <text|image> <jobDir>. Anything unreadable is a no.
import { hookVerdict, takeDraw } from './policy.mjs';

let verdict = { decision: 'deny', reason: 'Not available in this job.' };
try {
  const [kind, jobDir] = process.argv.slice(2);
  let raw = '';
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) raw += chunk;
  if (jobDir) {
    const call = JSON.parse(raw), said = hookVerdict(call, { kind, jobDir });
    verdict = said.decision === 'allow' && call.toolCall.name === 'generate_image' && !takeDraw(jobDir)
      ? { decision: 'deny', reason: 'This job has made all the pictures it may. Answer with the best one so far.' } : said;
  }
} catch { /* stays a no */ }
process.stdout.write(JSON.stringify(verdict));

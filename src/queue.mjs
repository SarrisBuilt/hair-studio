// The job list, kept in SQLite so a restart loses nothing. Two Gemini jobs run at a time, oldest first.
import { publicMessage } from './errors.mjs';

export const RESTARTED = 'Server restarted; tap Retry.';

export function createQueue({ db, handlers, limit = 2, log = console.error }) {
  const running = new Map(); // job id → { stop, done }
  let open = false;

  /** Puts a job's failure where the phone looks for it: on the photo set or render it was for. */
  function failTarget(job, error) {
    if (job.kind === 'analyze') return db.setPhotoSet(job.target_id, { analysis_status: 'failed', analysis_error: error });
    if (job.kind === 'barber') return db.setRender(job.target_id, { barber_status: 'failed' });
    // A front picture that is already there is worth keeping when only the side view failed.
    const r = db.render(job.target_id);
    if (r) db.setRender(r.id, r.front_out_path ? { status: 'done', error: `Side view: ${error}` } : { status: 'failed', error });
  }
  const finish = (job, error) => db.tx(() => {
    db.setJob(job.id, { status: error ? 'failed' : 'done', error, finished_at: Date.now() });
    if (error) failTarget(job, error);
  });

  function start(job) {
    const stop = new AbortController(), entry = { stop, done: null };
    db.setJob(job.id, { status: 'running', started_at: Date.now() });
    running.set(job.id, entry);
    entry.done = (async () => {
      let error = null;
      try { await handlers[job.kind]({ job, signal: stop.signal }); } catch (e) {
        error = stop.signal.aborted ? String(stop.signal.reason) : publicMessage(e);
        if (!stop.signal.aborted) log(`job ${job.kind} ${job.id}: ${e.code ?? ''} ${e.detail || e.stack || e}`);
      }
      finish(job, error);
    })().catch((e) => log(`job ${job.id} could not be closed: ${e.stack}`)).finally(() => { running.delete(job.id); pump(); });
  }
  function pump() {
    if (!open || running.size >= limit) return;
    for (const job of db.all("SELECT * FROM jobs WHERE status = 'queued' ORDER BY created_at, rowid LIMIT ?", limit - running.size)) start(job);
  }
  return {
    pump,
    running: () => running.size,
    /** After a restart, a run that was cut off has failed: Gemini may have billed it, so it is not sent again by itself. */
    open() {
      for (const job of db.all("SELECT * FROM jobs WHERE status = 'running'")) finish(job, RESTARTED);
      open = true; pump();
    },
    /** Stops all work for a photo set or render that is being deleted. */
    async cancel(targetIds) {
      const jobs = targetIds.flatMap((id) => db.openJobs(id));
      for (const job of jobs) if (job.status === 'queued') db.setJob(job.id, { status: 'failed', error: 'Deleted.', finished_at: Date.now() });
      await Promise.all(jobs.map((job) => { const r = running.get(job.id); r?.stop.abort('Deleted.'); return r?.done; }));
    },
    async close() {
      open = false;
      const all = [...running.values()];
      for (const r of all) r.stop.abort(RESTARTED);
      await Promise.all(all.map((r) => r.done));
    },
  };
}

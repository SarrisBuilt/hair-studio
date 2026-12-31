// What each kind of job does.
import { AppError } from './errors.mjs';
import { MIME, sniff } from './files.mjs';
import { ANALYSIS_SCHEMA, BARBER_SCHEMA, IMAGE_ORDER, analyzePrompt, barberPrompt, hasColorChange, nearestRatio, readAnalysis, readBarber, renderPrompt } from './prompts.mjs';
import { groupOfRender } from './styles.mjs';

const gone = () => new AppError(404, 'That was deleted.', 'gone');

/** Where a job goes was decided when it was asked for (app.mjs) and is kept with it. */
const routeOf = (job) => JSON.parse(job.input_json).route;

export function createHandlers({ db, files, ai }) {
  const inline = (rel) => ({ mimeType: MIME[rel.split('.').pop()], data: files.read(rel).toString('base64') });

  /** A question about photos with a JSON answer. A malformed answer gets one more try; anything else fails at once. */
  async function askJson({ job, signal, prompt, photos, schema, read }) {
    const images = photos.filter(Boolean).map(inline);
    for (let attempt = 1; ; attempt++) {
      const text = await ai.askJson({ route: routeOf(job), prompt, images, schema, signal });
      try { return read(text); } catch (e) { if (e.code !== 'bad_output' || attempt === 2) throw e; }
    }
  }

  async function analyze({ job, signal }) {
    const set = db.photoSet(job.target_id); if (!set) throw gone();
    db.setPhotoSet(set.id, { analysis_status: 'running', analysis_error: null });
    const result = await askJson({ job, signal, prompt: analyzePrompt(!!set.side_path, set.style_group), photos: [set.front_path, set.side_path], schema: ANALYSIS_SCHEMA, read: readAnalysis });
    if (set.style_group !== 'auto') result.style_group = set.style_group; // the picks were asked for that group, whatever the answer calls it
    const undecided = db.photoSet(set.id)?.style_group === 'auto'; // read now: a tap made while this ran wins
    db.setPhotoSet(set.id, { analysis_json: JSON.stringify(result), analysis_status: 'done', analysis_error: null, ...(undecided ? { style_group: result.style_group } : {}) });
  }

  /** One finished picture for one angle, kept in renders/. */
  async function drawAngle({ job, signal, render, set, angle, parent }) {
    const options = JSON.parse(render.options_json), side = angle === 'side';
    const photos = {
      base: side ? set.side_path : set.front_path,
      front: side ? db.render(render.id)?.front_out_path : null,
      parent: parent?.[`${angle}_out_path`],
      ref: side ? null : render.ref_image_path,
    };
    const given = IMAGE_ORDER.filter((role) => photos[role]);
    const made = await ai.renderImage({
      route: routeOf(job),
      prompt: renderPrompt({ given, angle, styleName: render.style_name, prompt: render.prompt, options, tweak: render.mode === 'tweak' ? options.tweak : null, styleGroup: groupOfRender(render) }),
      images: given.map((role) => inline(photos[role])),
      aspectRatio: nearestRatio(sniff(files.read(photos.base))),
      signal,
    });
    if (signal.aborted) throw new Error('stopped');
    return files.saveRender(render.id, angle, made);
  }

  /** Front first, then the side view with the finished front as its guide. Starts at the side when the front is already there. */
  async function render({ job, signal }) {
    let r = db.render(job.target_id); if (!r) throw gone();
    const set = db.photoSet(r.photo_set_id), options = JSON.parse(r.options_json);
    const parent = r.mode === 'tweak' ? db.render(r.parent_render_id ?? '') : null;
    if (r.mode === 'tweak' && !parent?.front_out_path) throw new AppError(409, 'The cut this change was based on was deleted.', 'gone');
    if (!r.front_out_path) {
      db.setRender(r.id, { status: 'rendering_front', error: null });
      db.setRender(r.id, { front_out_path: await drawAngle({ job, signal, render: r, set, angle: 'front', parent }) });
    }
    r = db.render(r.id); if (!r) throw gone();
    if (options.renderSide && set.side_path && !r.side_out_path) {
      db.setRender(r.id, { status: 'rendering_side', error: null });
      db.setRender(r.id, { side_out_path: await drawAngle({ job, signal, render: r, set, angle: 'side', parent }) });
    }
    db.setRender(r.id, { status: 'done', error: null });
  }

  async function barber({ job, signal }) {
    const r = db.render(job.target_id); if (!r?.front_out_path) throw gone();
    const set = db.photoSet(r.photo_set_id), options = JSON.parse(r.options_json), requireColor = !!options.allowColor;
    db.setRender(r.id, { barber_status: 'running' });
    const notes = await askJson({
      job, signal, schema: BARBER_SCHEMA,
      prompt: barberPrompt({ styleName: r.style_name, prompt: r.prompt, hasBase: !!set?.front_path, hasSide: !!r.side_out_path, styleGroup: groupOfRender(r), hasColor: hasColorChange({ options, prompt: r.prompt, tweak: options.tweak }), requireColor }),
      photos: [set?.front_path, r.front_out_path, r.side_out_path], // the order barberPrompt describes
      read: (text) => readBarber(text, { requireColor }),
    });
    db.setRender(r.id, { barber_notes_json: JSON.stringify(notes), barber_status: 'done' });
  }

  return { analyze, render, tweak: render, barber };
}

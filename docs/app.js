const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

/* Before and after slider */

const stage = $('.mirror-stage');
const handle = $('.handle');
let pos = 50;
let activePointer = null;

function setPos(value) {
  pos = Math.min(100, Math.max(0, value));
  const before = Math.round(pos);
  stage.style.setProperty('--pos', `${pos}%`);
  handle.setAttribute('aria-valuenow', before);
  handle.setAttribute('aria-valuetext', `${before}% before, ${100 - before}% after`);
}

// First real use retires the tooltip and the pulse for good.
function markUsed() {
  handle.classList.add('is-used');
  handle.classList.remove('is-pulsing');
}

function moveTo(event) {
  const { left, width } = stage.getBoundingClientRect();
  setPos(((event.clientX - left) / width) * 100);
  markUsed();
}

stage.addEventListener('pointerdown', (event) => {
  if (!event.isPrimary || event.button !== 0) return;
  activePointer = event.pointerId;
  // A touch may be the start of a page scroll, so it waits for a move or a tap.
  if (event.pointerType !== 'touch') moveTo(event);
  stage.setPointerCapture(event.pointerId);
});

stage.addEventListener('pointermove', (event) => {
  if (event.pointerId === activePointer) moveTo(event);
});

stage.addEventListener('pointerup', (event) => {
  if (event.pointerId !== activePointer) return;
  moveTo(event);
  activePointer = null;
});

// Fires when the browser takes the gesture over for vertical scrolling.
stage.addEventListener('pointercancel', () => { activePointer = null; });

// Lets arrow keys carry on from wherever a click or drag ended.
stage.addEventListener('click', () => handle.focus({ preventScroll: true }));

handle.addEventListener('keydown', (event) => {
  if (event.altKey || event.ctrlKey || event.metaKey) return;
  const step = event.shiftKey ? 15 : 5;
  const next = {
    ArrowLeft: pos - step,
    ArrowDown: pos - step,
    ArrowRight: pos + step,
    ArrowUp: pos + step,
    Home: 0,
    End: 100,
  }[event.key];
  if (next === undefined) return;
  event.preventDefault();
  setPos(next);
  markUsed();
});

// On phones the stage starts below the fold, so pulse when it is first seen.
new IntersectionObserver((entries, observer) => {
  if (!entries.some((entry) => entry.isIntersecting)) return;
  observer.disconnect();
  if (!handle.classList.contains('is-used')) handle.classList.add('is-pulsing');
}, { threshold: 0.4 }).observe(stage);

/* Subject and cut switcher */

const imgBefore = $('.img-before');
const imgAfter = $('.img-after');
const subjectButtons = $$('[data-subject]');
const cutGroups = $$('[data-cuts]');

// Holding the Image objects keeps every portrait loaded, so a swap never blanks.
const portraits = Object.fromEntries(
  ['mens-before', 'mens-crop', 'mens-buzz', 'womens-before', 'womens-bob', 'womens-copper'].map((name) => {
    const image = new Image();
    image.src = `./assets/${name}.webp`;
    return [name, image];
  }),
);

let latestSwap = 0;

function press(button, group) {
  for (const other of group) other.setAttribute('aria-pressed', other === button);
}

async function render() {
  const { subject } = $('[data-subject][aria-pressed="true"]').dataset;
  for (const group of cutGroups) group.hidden = group.dataset.cuts !== subject;

  const cutButton = $(`[data-cuts="${subject}"] [aria-pressed="true"]`);
  const { cut } = cutButton.dataset;
  for (const card of $$('[data-card]')) card.hidden = card.dataset.card !== cut;

  // Swap both layers together once decoded; a newer choice wins over a slow one.
  const swap = ++latestSwap;
  const before = portraits[`${subject}-before`];
  const after = portraits[cut];
  await Promise.allSettled([before.decode(), after.decode()]);
  if (swap !== latestSwap) return;
  imgBefore.src = before.src;
  imgBefore.alt = 'Before: the original portrait';
  imgAfter.src = after.src;
  imgAfter.alt = `After: ${cutButton.textContent.trim()}`;
}

for (const button of subjectButtons) {
  button.addEventListener('click', () => {
    press(button, subjectButtons);
    render();
  });
}

for (const group of cutGroups) {
  const buttons = $$('[data-cut]', group);
  for (const button of buttons) {
    button.addEventListener('click', () => {
      press(button, buttons);
      render();
    });
  }
}

/* Chair card */

const cardToggle = $('.card-toggle');
const chairCard = $('#chair-card');

cardToggle.addEventListener('click', () => {
  chairCard.hidden = !chairCard.hidden;
  cardToggle.setAttribute('aria-expanded', !chairCard.hidden);
});

/* Quickstart tabs */

const tabs = $$('[role="tab"]');

function selectTab(selected) {
  for (const tab of tabs) {
    const on = tab === selected;
    tab.setAttribute('aria-selected', on);
    tab.tabIndex = on ? 0 : -1;
    document.getElementById(tab.getAttribute('aria-controls')).hidden = !on;
  }
}

tabs.forEach((tab, index) => {
  tab.addEventListener('click', () => selectTab(tab));
  tab.addEventListener('keydown', (event) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const next = {
      ArrowLeft: index - 1,
      ArrowRight: index + 1,
      Home: 0,
      End: tabs.length - 1,
    }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    const target = tabs[(next + tabs.length) % tabs.length];
    selectTab(target);
    target.focus();
  });
});

/* Copy buttons */

const copyStatus = $('#copy-status');

function legacyCopy(text, button) {
  const area = document.createElement('textarea');
  area.value = text;
  area.readOnly = true;
  area.style.cssText = 'position:fixed;top:0;left:-9999px;font-size:16px';
  document.body.append(area);
  area.select();
  let copied = false;
  try {
    copied = document.execCommand('copy');
  } catch {
    // Blocked by the browser: the caller selects the text instead.
  }
  area.remove();
  button.focus({ preventScroll: true });
  return copied;
}

async function copyText(text, button) {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Permission denied: try the older route.
  }
  return legacyCopy(text, button);
}

for (const button of $$('.copy')) {
  const label = $('.copy-text', button);
  const pre = $('pre', button.closest('.code'));
  let timer;

  button.addEventListener('click', async () => {
    const copied = await copyText(pre.textContent, button);
    if (!copied) getSelection().selectAllChildren(pre);

    label.textContent = copied ? 'Copied' : 'Select text';
    button.classList.toggle('is-copied', copied);
    copyStatus.textContent = copied
      ? 'Copied to clipboard.'
      : 'Copying is blocked. The text is selected, so you can copy it yourself.';

    clearTimeout(timer);
    timer = setTimeout(() => {
      label.textContent = 'Copy';
      button.classList.remove('is-copied');
      copyStatus.textContent = '';
    }, 2000);
  });
}

// Going back, and leaving a form with changes that aren't saved. Telegram's
// own Back button always does what the page's ← does: the last page opened
// (useBack) is the one that closes.

import { useEffect, useRef } from 'react';

const tg = window.Telegram?.WebApp;
const pages = []; // open pages' back handlers, the newest last
const unsaved = new Set(); // forms with changes

/** Asks yes/no in Telegram's own dialog (the browser's outside Telegram). */
export function ask(text, go) {
  if (tg?.initData && tg.showConfirm) tg.showConfirm(text, (ok) => ok && go());
  else if (window.confirm(text)) go();
}

/** Runs `go`, asking first when a form on screen has unsaved changes. */
export function leave(go) {
  if (unsaved.size) ask('មានការកែប្រែមិនទាន់រក្សាទុក។ ចាកចេញដោយមិនរក្សាទុក?', go);
  else go();
}

const press = () => leave(() => pages.at(-1)?.current());
tg?.BackButton?.onClick(press);
const refresh = () => (pages.length ? tg?.BackButton?.show() : tg?.BackButton?.hide());

/** While `open`, Telegram's Back button runs `back`. */
export function useBack(open, back) {
  const latest = useRef(back);
  useEffect(() => { latest.current = back; });
  useEffect(() => {
    if (!open) return undefined;
    pages.push(latest);
    refresh();
    return () => { pages.splice(pages.indexOf(latest), 1); refresh(); };
  }, [open]);
}

/** Marks a form as changed: leaving the page asks first. */
export function useUnsaved(dirty) {
  useEffect(() => {
    if (!dirty) return undefined;
    const form = {};
    unsaved.add(form);
    return () => { unsaved.delete(form); };
  }, [dirty]);
}

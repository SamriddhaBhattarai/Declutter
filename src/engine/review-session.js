'use strict';
// REVIEW SESSION: remembers keep/delete choices and undoes them correctly.
//
// The old version stored only HOW LONG the queue was, so undo could leave the wrong
// file queued. Here every step stores WHICH items changed and what they were before.
// It never touches files.

class ReviewSession {
  #choices = new Map(); // id -> 'keep' or 'delete'
  #history = [];
  #ids;

  constructor(ids) {
    this.#ids = new Set(ids);
  }

  // Takes many ids, so a whole gallery selection becomes ONE undo step.
  decide(ids, choice) {
    if (choice !== 'keep' && choice !== 'delete') throw new Error('Choice must be keep or delete');
    this.#change(ids, choice);
  }

  // Taking something out of the queue makes it undecided again. That is undoable too.
  unqueue(id) {
    if (this.#choices.get(id) !== 'delete') return false;
    this.#change([id], undefined);
    return true;
  }

  undo() {
    const step = this.#history.pop();
    if (!step) return [];
    for (const { id, before } of step) this.#set(id, before);
    return step.map(change => change.id);
  }

  // Files that have really moved leave the session, so undo can never touch them.
  forget(ids) {
    const gone = new Set(ids);
    for (const id of gone) { this.#ids.delete(id); this.#choices.delete(id); }
    this.#history = this.#history.map(step => step.filter(c => !gone.has(c.id))).filter(step => step.length);
  }

  get queue() { return [...this.#ids].filter(id => this.#choices.get(id) === 'delete'); }
  get kept() { return [...this.#ids].filter(id => this.#choices.get(id) === 'keep'); }
  get canUndo() { return this.#history.length > 0; }
  // What the next undo would take back, so the screen can name it.
  get last() {
    const step = this.#history.at(-1);
    return step ? { id: step[0].id, count: step.length, choice: this.#choices.get(step[0].id) || null } : null;
  }
  get undecided() { return [...this.#ids].filter(id => !this.#choices.has(id)); }

  #change(ids, choice) {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return;
    // Check everything first, so a bad id cannot leave the change half done.
    for (const id of unique) if (!this.#ids.has(id)) throw new Error('Unknown item');
    this.#history.push(unique.map(id => ({ id, before: this.#choices.get(id) })));
    for (const id of unique) this.#set(id, choice);
  }

  #set(id, choice) {
    if (choice === undefined) this.#choices.delete(id);
    else this.#choices.set(id, choice);
  }
}

module.exports = { ReviewSession };

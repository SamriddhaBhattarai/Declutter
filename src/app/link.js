'use strict';
// The main process's side of the conversation with a service process.

const path = require('node:path');
const { utilityProcess } = require('electron');

class Link {
  #child = null;
  #waiting = new Map();
  #next = 0;

  constructor(role, { onProgress = () => {}, onQuestion = async () => [] } = {}) {
    Object.assign(this, { role, onProgress, onQuestion });
  }

  #start() {
    const child = utilityProcess.fork(path.join(__dirname, 'service.js'), [this.role], { serviceName: `Declutter ${this.role}` });
    child.on('message', async message => {
      if (message.progress) return this.onProgress(message.progress);
      if (message.question) {
        // If anything goes wrong while asking, the answer is "nothing approved".
        const answer = await Promise.resolve(this.onQuestion(message.details)).catch(() => []);
        return child.postMessage({ answerTo: message.question, answer });
      }
      const call = this.#waiting.get(message.id);
      this.#waiting.delete(message.id);
      if (message.error) call?.reject(new Error(message.error));
      else call?.resolve(message.result);
    });
    child.on('exit', () => {
      if (this.#child === child) this.#child = null;
      for (const { reject } of this.#waiting.values()) reject(new Error(this.stopped ? 'Stopped. Nothing was changed' : 'Something stopped unexpectedly. Please try again'));
      this.stopped = false;
      this.#waiting.clear();
    });
    return child;
  }

  call(job, input) {
    this.#child ??= this.#start();
    const id = ++this.#next;
    return new Promise((resolve, reject) => {
      this.#waiting.set(id, { resolve, reject });
      this.#child.postMessage({ id, job, input });
    });
  }

  get running() { return this.#child !== null; }
  stop() { if (this.#child) { this.stopped = true; this.#child.kill(); } }
}

module.exports = { Link };

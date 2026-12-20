import { siteUrl } from './core.js';
export class WorkerTabs {
  constructor(api) {
    this.api = api;
    this.slots = new Map();
    this.limit = 1;
  }
  slot(id = 'legacy') {
    const slot = this.slots.get(id);
    if (!slot)
      throw Object.assign(new Error('Worker tidak terdaftar.'), { code: 130, kind: 'lease_lost' });
    return slot;
  }
  async save() {
    await this.api.storage?.session?.set({
      sakuraOwnedTabs: [
        ...new Set(
          [...this.slots.values()].filter((s) => s.created && s.tabId !== null).map((s) => s.tabId),
        ),
      ],
    });
  }
  async bind(tabId) {
    const saved = await this.api.storage?.session?.get('sakuraOwnedTabs');
    for (const id of saved?.sakuraOwnedTabs ?? [])
      if (id !== tabId) await this.api.tabs.remove(id).catch(() => {});
    this.slots.clear();
    this.slots.set('legacy', this.make('legacy', tabId, false));
    await this.save();
  }
  make(id, tabId, created) {
    return {
      id,
      tabId,
      created,
      initialized: !created,
      queue: Promise.resolve(),
      controlQueue: Promise.resolve(),
      controller: new AbortController(),
      assignment: null,
      lastResponse: null,
      phase: 'idle',
    };
  }
  async init(count, limit) {
    if (
      !Number.isSafeInteger(limit) ||
      limit < 1 ||
      !Number.isSafeInteger(count) ||
      count < 1 ||
      count > limit
    )
      throw new Error('Batas worker tidak valid.');
    if (this.slots.size !== 1) throw new Error('Pool sudah dibuat.');
    this.limit = limit;
    const first = this.slot();
    const original = await this.api.tabs.get(first.tabId);
    siteUrl(original.url);
    this.slots.set('worker-1', first);
    for (let i = 2; i <= count; i++) {
      const tab = await this.api.tabs.create({
        url: 'about:blank',
        active: false,
        ...(original.windowId === undefined ? {} : { windowId: original.windowId }),
      });
      this.slots.set(`worker-${i}`, this.make(`worker-${i}`, tab.id, true));
      await this.save();
    }
    return { workers: count };
  }
  matches(slot, scope) {
    return (
      !!slot.assignment &&
      slot.assignment.jobId === scope.jobId &&
      slot.assignment.leaseVersion === scope.leaseVersion
    );
  }
  async assign(workerId, jobId, leaseVersion) {
    if (
      typeof jobId !== 'string' ||
      !jobId ||
      typeof leaseVersion !== 'string' ||
      !/^\d+$/.test(leaseVersion)
    )
      throw new Error('Lease worker tidak valid.');
    const slot = this.slot(workerId);
    await this.cancel(workerId, false);
    await this.prepare(workerId);
    slot.assignment = { jobId, leaseVersion };
    slot.controller = new AbortController();
    slot.phase = 'running';
    return { bound: true };
  }
  async cancel(workerId, destroy = true) {
    const slot = this.slot(workerId);
    slot.assignment = null;
    slot.phase = 'idle';
    slot.controller.abort();
    const key = slot.assetKey;
    if (key) {
      globalThis.__sakuraAssetRequests?.get(key)?.abort();
      await this.api.scripting
        .executeScript({
          target: { tabId: slot.tabId },
          world: 'ISOLATED',
          func: (k) => globalThis.__sakuraAssetRequests?.get(k)?.abort(),
          args: [key],
        })
        .catch(() => {});
    }
    if (slot.created && destroy && slot.tabId !== null) {
      await this.api.tabs.remove(slot.tabId).catch(() => {});
      await slot.queue.catch(() => {});
      slot.tabId = null;
      slot.initialized = false;
      await this.save();
    } else await slot.queue.catch(() => {});
    return { cancelled: true };
  }
  async reset(workerId) {
    const slot = this.slot(workerId);
    await this.cancel(workerId);
    if (!slot.created) {
      try {
        await this.api.tabs.get(slot.tabId);
      } catch {
        slot.created = true;
      }
    }
    if (slot.created) {
      const tab = await this.api.tabs.create({ url: 'about:blank', active: false });
      slot.tabId = tab.id;
      slot.initialized = false;
      await this.save();
    }
    slot.controller = new AbortController();
    return { reset: true };
  }
  async prepare(workerId) {
    const slot = this.slot(workerId);
    if (slot.tabId === null) {
      const tab = await this.api.tabs.create({ url: 'about:blank', active: false });
      slot.tabId = tab.id;
      slot.initialized = false;
      await this.save();
    }
    return slot;
  }
  async shutdown() {
    const slots = [...new Set(this.slots.values())];
    // Stop navigations first, then drain each worker's controls before clearing
    // the pool so a reconnect cannot inherit an old assignment/reset.
    for (const slot of slots) slot.controller.abort();
    await Promise.allSettled(slots.map((slot) => slot.controlQueue));
    await Promise.allSettled(slots.map((slot) => this.cancel(slot.id)));
    this.slots.clear();
    await this.save();
  }
  status() {
    return [...this.slots.entries()]
      .filter(([id]) => id !== 'legacy' || this.slots.size === 1)
      .map(([workerId, s]) => ({
        workerId,
        tabId: s.tabId,
        phase: s.phase,
        assigned: !!s.assignment,
      }));
  }
}

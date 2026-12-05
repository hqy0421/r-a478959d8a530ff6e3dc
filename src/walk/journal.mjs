export const storageKey = "storyroute:workspace:1";

// 已听认领以“楼层/路段/讲解点”为键：同一投影坐标上不同楼层的讲解各自保留记录。
export function routeClaim(legId, stopId, floorId = "") {
  return (floorId ? floorId + "/" : "") + legId + "/" + stopId;
}

export class Journal {
  constructor(runId, events = []) {
    this.runId = runId;
    this.events = structuredClone(events);
    this.claims = new Set(
      this.events.filter(event => event.kind === "cue")
        .map(event => routeClaim(event.legId, event.stopId, event.floorId ?? "")),
    );
  }

  claimed(legId, stopId, floorId = "") {
    return this.claims.has(routeClaim(legId, stopId, floorId));
  }

  append(kind, details) {
    const event = { ...details, kind, runId: this.runId, number: this.events.length + 1 };
    this.events.push(event);
    if (kind === "cue") this.claims.add(routeClaim(details.legId, details.stopId, details.floorId ?? ""));
    return event;
  }

  select(kind = "") {
    return this.events.filter(event => !kind || event.kind === kind);
  }
}

export function readState(storage) {
  try {
    const data = JSON.parse(storage.getItem(storageKey) ?? "null");
    if (data?.schema === 1 && typeof data.packs === "object" && data.packs &&
        typeof data.sessions === "object" && data.sessions) return data;
  } catch {
    // The browser may block storage or the workspace may be corrupt.
  }
  return { schema: 1, active: "tidal-pier", packs: {}, sessions: {} };
}

export function writeState(storage, data) {
  try {
    storage.setItem(storageKey, JSON.stringify(data));
    return true;
  } catch {
    return false;
  }
}

export function exportJournal(pack, journal) {
  return JSON.stringify({ schema: 1, exhibitId: pack.id, runId: journal.runId, events: journal.select() }, null, 2);
}
